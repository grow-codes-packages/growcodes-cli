/**
 * Which AI apps (Claude, Codex, Antigravity) are installed on this machine,
 * whether their Grow MCP entry exists and which skills pack version they
 * have. Used by `growcodes setup --client auto` and `growcodes doctor`.
 * Detection looks only at the apps' config folders, never at running
 * processes.
 */
import { MCP_SERVER_NAME } from '../constants.js';
import { pathExists, readJsonObject, readTextIfExists } from '../fs-utils.js';
import { pathFor, type HarnessPaths } from '../paths.js';
import type { Runtime } from '../runtime.js';

/** Apps `growcodes setup` can configure. */
export const SETUP_CLIENTS = ['claude', 'codex', 'antigravity'] as const;

/** One app `growcodes setup` can configure. */
export type SetupClient = (typeof SETUP_CLIENTS)[number];

/** What this machine has for one app. */
export interface AppStatus {
  client: SetupClient;
  /** The app's config folder exists. */
  detected: boolean;
  /** Config folders that were checked (the first existing one when detected). */
  configDir: string;
  /** A Grow MCP server entry is configured for the app. */
  mcpConfigured: boolean;
  /** Version of the Grow skills pack installed for the app, null when none. */
  skillsVersion: string | null;
}

/** Skill whose installed copy carries the pack version. */
const VERSION_SKILL = 'grow-work-next-step';

/**
 * Reads the pack version from the notice line of a generated skill file
 * (`<!-- Grow Codes skills pack v1.2.0. ... -->`) or a marked block
 * (`<!-- grow-codes:begin v1.2.0 -->`).
 *
 * @param text - File content (null = missing).
 */
export function packVersionOf(text: string | null): string | null {
  if (!text) return null;
  const match =
    /Grow Codes skills pack v(\d+\.\d+\.\d+)/.exec(text) ??
    /<!-- grow-codes:begin v(\d+\.\d+\.\d+) -->/.exec(text);
  return match ? match[1] : null;
}

/**
 * Whether a JSON config has an `mcpServers.grow` entry (unreadable = false).
 *
 * @param file - JSON file.
 */
async function jsonHasServer(file: string): Promise<boolean> {
  const doc = await readJsonObject(file).catch(() => null);
  const servers = doc?.mcpServers as Record<string, unknown> | undefined;
  return Boolean(servers && servers[MCP_SERVER_NAME]);
}

/**
 * First existing directory of a list.
 *
 * @param dirs - Candidates.
 */
async function firstExisting(dirs: string[]): Promise<string | null> {
  for (const dir of dirs) if (await pathExists(dir)) return dir;
  return null;
}

/**
 * Inspects Claude, Codex and Antigravity on this machine.
 *
 * @param rt - Runtime.
 * @param paths - Harness paths for this OS.
 */
export async function inspectApps(
  rt: Runtime,
  paths: HarnessPaths,
): Promise<AppStatus[]> {
  const p = pathFor(rt.platform);

  const claudeDirs = [paths.claudeHome, p.dirname(paths.claudeDesktopConfig)];
  const claudeDir = await firstExisting(claudeDirs);
  const claudeCodeFile = paths.claudeCodeConfig;
  const claude: AppStatus = {
    client: 'claude',
    detected: claudeDir !== null,
    configDir: claudeDir ?? claudeDirs[0],
    mcpConfigured:
      (await jsonHasServer(paths.claudeDesktopConfig)) ||
      (await jsonHasServer(claudeCodeFile)),
    skillsVersion: packVersionOf(
      await readTextIfExists(
        p.join(paths.claudeSkillsDir, VERSION_SKILL, 'SKILL.md'),
      ).catch(() => null),
    ),
  };

  const codexToml = (await readTextIfExists(paths.codexConfig).catch(
    () => null,
  )) as string | null;
  const codex: AppStatus = {
    client: 'codex',
    detected: await pathExists(paths.codexHome),
    configDir: paths.codexHome,
    mcpConfigured: new RegExp(
      `^\\[mcp_servers\\.${MCP_SERVER_NAME}\\]`,
      'm',
    ).test(codexToml ?? ''),
    skillsVersion: packVersionOf(
      await readTextIfExists(
        p.join(paths.codexSkillsDir, VERSION_SKILL, 'SKILL.md'),
      ).catch(() => null),
    ),
  };

  // Antigravity 2.x keeps personal customizations in ~/.gemini/config; the
  // ~/.gemini/antigravity data folder alone also means it is installed.
  const antigravity: AppStatus = {
    client: 'antigravity',
    detected:
      (await pathExists(paths.antigravityConfigDir)) ||
      (await pathExists(p.dirname(paths.antigravityLegacyMcpConfig))),
    configDir: paths.antigravityConfigDir,
    mcpConfigured: await jsonHasServer(paths.antigravityMcpConfig),
    skillsVersion: packVersionOf(
      await readTextIfExists(
        p.join(paths.antigravitySkillsDir, VERSION_SKILL, 'SKILL.md'),
      ).catch(() => null),
    ),
  };
  return [claude, codex, antigravity];
}
