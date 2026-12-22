/**
 * Which AI apps are installed on this machine, whether their Grow MCP entry
 * exists and which skills pack version they have. Used by
 * `growcodes setup --client auto` and `growcodes doctor`. Detection looks only
 * at the apps' config folders, never at running processes.
 */
import { MCP_SERVER_NAME } from '../constants.js';
import { pathExists, readJsonObject, readTextIfExists } from '../fs-utils.js';
import { pathFor, type HarnessPaths } from '../paths.js';
import type { Runtime } from '../runtime.js';

/** Apps `growcodes setup` can configure. */
export const SETUP_CLIENTS = [
  'claude',
  'codex',
  'antigravity',
  'opencode',
  'copilot',
  'windsurf',
  'pi',
  'kilo',
  'cline',
  'roo',
] as const;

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
 * Whether a JSON config has `<key>.grow` (unreadable = false).
 *
 * @param file - JSON file.
 * @param key - Top-level server map key (`mcpServers` or `servers`).
 */
async function jsonHasServer(
  file: string,
  key = 'mcpServers',
): Promise<boolean> {
  const doc = await readJsonObject(file).catch(() => null);
  const servers = doc?.[key] as Record<string, unknown> | undefined;
  return Boolean(
    servers &&
    typeof servers === 'object' &&
    !Array.isArray(servers) &&
    servers[MCP_SERVER_NAME],
  );
}

/**
 * Whether an OpenCode/Kilo JSON config has `mcp.grow` or `mcp.servers.grow`
 * (unreadable = false).
 *
 * @param file - JSON file.
 */
async function jsonHasOpenCodeServer(file: string): Promise<boolean> {
  const doc = await readJsonObject(file).catch(() => null);
  const mcp = doc?.mcp as Record<string, unknown> | undefined;
  if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)) return false;
  if (mcp[MCP_SERVER_NAME]) return true;
  const nested = mcp.servers as Record<string, unknown> | undefined;
  return Boolean(
    nested &&
    typeof nested === 'object' &&
    !Array.isArray(nested) &&
    nested[MCP_SERVER_NAME],
  );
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
 * Reads the installed Grow skills pack version from `<skillsDir>/grow-work-next-step/SKILL.md`.
 *
 * @param join - OS path joiner.
 * @param skillsDir - Harness skills directory.
 */
async function installedSkillsVersion(
  join: (...parts: string[]) => string,
  skillsDir: string,
): Promise<string | null> {
  return packVersionOf(
    await readTextIfExists(join(skillsDir, VERSION_SKILL, 'SKILL.md')).catch(
      () => null,
    ),
  );
}

/**
 * Inspects all supported AI apps on this machine.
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
    skillsVersion: await installedSkillsVersion(p.join, paths.claudeSkillsDir),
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
    skillsVersion: await installedSkillsVersion(p.join, paths.codexSkillsDir),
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
    skillsVersion: await installedSkillsVersion(
      p.join,
      paths.antigravitySkillsDir,
    ),
  };

  const opencode: AppStatus = {
    client: 'opencode',
    detected: await pathExists(paths.opencodeConfigDir),
    configDir: paths.opencodeConfigDir,
    mcpConfigured: await jsonHasOpenCodeServer(paths.opencodeConfig),
    skillsVersion: await installedSkillsVersion(
      p.join,
      paths.opencodeSkillsDir,
    ),
  };

  const copilot: AppStatus = {
    client: 'copilot',
    detected: await pathExists(paths.copilotHome),
    configDir: paths.copilotHome,
    mcpConfigured:
      (await jsonHasServer(paths.copilotMcpConfig, 'mcpServers')) ||
      (await jsonHasServer(paths.vscodeMcpConfig, 'servers')),
    skillsVersion: await installedSkillsVersion(p.join, paths.copilotSkillsDir),
  };

  const windsurf: AppStatus = {
    client: 'windsurf',
    detected: await pathExists(paths.windsurfConfigDir),
    configDir: paths.windsurfConfigDir,
    mcpConfigured: await jsonHasServer(paths.windsurfMcpConfig),
    skillsVersion: await installedSkillsVersion(
      p.join,
      paths.windsurfSkillsDir,
    ),
  };

  const pi: AppStatus = {
    client: 'pi',
    detected: await pathExists(paths.piHome),
    configDir: paths.piHome,
    mcpConfigured: await jsonHasServer(paths.piMcpConfig),
    skillsVersion: await installedSkillsVersion(p.join, paths.piSkillsDir),
  };

  const kilo: AppStatus = {
    client: 'kilo',
    detected: await pathExists(paths.kiloConfigDir),
    configDir: paths.kiloConfigDir,
    mcpConfigured: await jsonHasOpenCodeServer(paths.kiloConfig),
    skillsVersion: await installedSkillsVersion(p.join, paths.kiloSkillsDir),
  };

  const clineDirs = [paths.clineStorageDir, p.dirname(paths.clineSkillsDir)];
  const clineDir = await firstExisting(clineDirs);
  const cline: AppStatus = {
    client: 'cline',
    detected: clineDir !== null,
    configDir: clineDir ?? clineDirs[0],
    mcpConfigured: await jsonHasServer(paths.clineMcpConfig),
    skillsVersion: await installedSkillsVersion(p.join, paths.clineSkillsDir),
  };

  const rooDirs = [paths.rooStorageDir, p.dirname(paths.rooSkillsDir)];
  const rooDir = await firstExisting(rooDirs);
  const roo: AppStatus = {
    client: 'roo',
    detected: rooDir !== null,
    configDir: rooDir ?? rooDirs[0],
    mcpConfigured: await jsonHasServer(paths.rooMcpConfig),
    skillsVersion: await installedSkillsVersion(p.join, paths.rooSkillsDir),
  };

  return [
    claude,
    codex,
    antigravity,
    opencode,
    copilot,
    windsurf,
    pi,
    kilo,
    cline,
    roo,
  ];
}
