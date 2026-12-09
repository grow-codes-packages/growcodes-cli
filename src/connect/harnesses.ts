/**
 * `growcodes connect <harness>`: writes each harness's MCP config and installs
 * the skills pack. Every step is recorded as an action so `--dry-run` shows
 * exactly what would change.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_API_URL,
  DEFAULT_MCP_URL,
  ENV,
  MCP_SERVER_NAME,
} from '../constants.js';
import {
  backupOnce,
  pathExists,
  readJsonObject,
  readTextIfExists,
  writeFileAtomic,
} from '../fs-utils.js';
import type { HarnessPaths } from '../paths.js';
import type { Runtime } from '../runtime.js';
import {
  removeMarkedBlock,
  upsertMarkedBlock,
  tomlString,
  upsertJsonMcpServer,
  upsertTomlTable,
} from './config-files.js';
import {
  readPackFile,
  skillDirs,
  type PackHarness,
  type SkillsPack,
} from './skills-pack.js';

/** How the harness reaches Grow. */
export type ConnectMode = 'proxy' | 'remote';

/** Options of one connect run. */
export interface ConnectOptions {
  mode: ConnectMode;
  dryRun: boolean;
  skills: boolean;
  /** Override the proxy command (default: node + this CLI's script). */
  command?: string;
  /** Override the harness MCP config file. */
  configPath?: string;
  /** Antigravity: also install rules/workflows into this project folder. */
  workspace?: string;
  /** Claude: register with Claude Code via `claude mcp add-json`. */
  claudeCode: boolean;
  /** Write configs even when the harness looks absent. */
  force: boolean;
  apiUrl: string;
  mcpUrl: string;
}

/** One planned or applied change. */
export interface ConnectAction {
  action: 'write' | 'copy' | 'run' | 'skip' | 'hint';
  target?: string;
  detail: string;
}

/** Result of a connect run. */
export interface ConnectReport {
  harness: PackHarness;
  mode: ConnectMode;
  dryRun: boolean;
  packVersion: string | null;
  actions: ConnectAction[];
}

/** stdio launch spec of `growcodes mcp`. */
export interface ProxyLaunch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/**
 * Launch spec for the stdio proxy. Uses the absolute node binary and CLI
 * script by default so GUI apps with a minimal PATH (macOS) and Windows
 * (no `.cmd` shims without a shell) can start it.
 *
 * @param rt - Runtime.
 * @param opts - Connect options.
 */
export function proxyLaunch(
  rt: Runtime,
  opts: Pick<ConnectOptions, 'command' | 'apiUrl' | 'mcpUrl'>,
): ProxyLaunch {
  const env: Record<string, string> = {};
  if (opts.apiUrl !== DEFAULT_API_URL) env[ENV.apiUrl] = opts.apiUrl;
  if (opts.mcpUrl !== DEFAULT_MCP_URL) env[ENV.mcpUrl] = opts.mcpUrl;
  const launch: ProxyLaunch = opts.command
    ? { command: opts.command, args: ['mcp'] }
    : { command: rt.execPath, args: [rt.scriptPath, 'mcp'] };
  return Object.keys(env).length ? { ...launch, env } : launch;
}

/** Collects actions and applies them unless dry-run. */
class Plan {
  readonly actions: ConnectAction[] = [];

  /**
   * @param dryRun - Record only.
   */
  constructor(private readonly dryRun: boolean) {}

  /**
   * Writes a text file (one `.growcodes.bak` backup of the previous version).
   *
   * @param file - Destination.
   * @param text - Content.
   * @param detail - Description.
   */
  async write(file: string, text: string, detail: string): Promise<void> {
    this.actions.push({ action: 'write', target: file, detail });
    if (this.dryRun) return;
    await backupOnce(file);
    await writeFileAtomic(file, text, 0o600);
  }

  /**
   * Replaces a skill directory with verified pack files.
   *
   * @param pack - Skills pack.
   * @param dest - Destination directory.
   * @param files - Pack files and their path inside the directory.
   * @param detail - Description.
   */
  async installDir(
    pack: SkillsPack,
    dest: string,
    files: Array<{ rel: string; inner: string }>,
    detail: string,
  ): Promise<void> {
    const contents = await Promise.all(
      files.map(async (f) => ({
        ...f,
        bytes: await readPackFile(pack, f.rel),
      })),
    );
    this.actions.push({ action: 'copy', target: dest, detail });
    if (this.dryRun) return;
    await fs.rm(dest, { recursive: true, force: true });
    for (const file of contents) {
      await writeFileAtomic(
        path.join(dest, ...file.inner.split('/')),
        file.bytes,
        0o644,
      );
    }
  }

  /**
   * Records a note for the user.
   *
   * @param detail - Text.
   * @param target - Optional path.
   */
  hint(detail: string, target?: string): void {
    this.actions.push({
      action: 'hint',
      detail,
      ...(target ? { target } : {}),
    });
  }

  /**
   * Records a skipped step.
   *
   * @param detail - Why.
   * @param target - Optional path.
   */
  skip(detail: string, target?: string): void {
    this.actions.push({
      action: 'skip',
      detail,
      ...(target ? { target } : {}),
    });
  }

  /**
   * Records a subprocess run.
   *
   * @param detail - Description.
   */
  ran(detail: string): void {
    this.actions.push({ action: 'run', detail });
  }
}

/**
 * Installs `<prefix><name>/…` skill dirs into a destination root.
 *
 * @param plan - Plan.
 * @param pack - Skills pack.
 * @param harness - Harness key.
 * @param prefix - Layout prefix in the pack.
 * @param destRoot - Destination root.
 */
async function installSkills(
  plan: Plan,
  pack: SkillsPack,
  harness: PackHarness,
  prefix: string,
  destRoot: string,
): Promise<void> {
  for (const dir of skillDirs(pack, harness, prefix)) {
    if (!dir.name.startsWith('grow-')) {
      plan.skip(`not a Grow skill: ${dir.name}`);
      continue;
    }
    await plan.installDir(
      pack,
      path.join(destRoot, dir.name),
      dir.files,
      `skill ${dir.name}`,
    );
  }
}

/**
 * Connects Claude Desktop (stdio proxy in claude_desktop_config.json),
 * Claude Code (`claude mcp add-json`) and installs Claude Code skills.
 *
 * @param rt - Runtime.
 * @param paths - Harness paths.
 * @param opts - Options.
 * @param pack - Skills pack (null = not bundled).
 */
export async function connectClaude(
  rt: Runtime,
  paths: HarnessPaths,
  opts: ConnectOptions,
  pack: SkillsPack | null,
): Promise<ConnectReport> {
  const plan = new Plan(opts.dryRun);
  const launch = proxyLaunch(rt, opts);
  const desktopFile = opts.configPath ?? paths.claudeDesktopConfig;
  if (opts.mode === 'remote') {
    plan.hint(
      `Claude Desktop: Settings → Connectors → Add custom connector → ${opts.mcpUrl}`,
    );
  } else if (
    opts.force ||
    opts.configPath ||
    (await pathExists(path.dirname(desktopFile)))
  ) {
    const { text } = upsertJsonMcpServer(
      await readJsonObject(desktopFile),
      MCP_SERVER_NAME,
      { ...launch },
    );
    await plan.write(
      desktopFile,
      text,
      `Claude Desktop MCP server "${MCP_SERVER_NAME}" (restart Claude Desktop)`,
    );
  } else {
    plan.skip(
      'Claude Desktop not found (use --force to write its config anyway)',
      desktopFile,
    );
  }

  const codeEntry =
    opts.mode === 'remote'
      ? { type: 'http', url: opts.mcpUrl }
      : { type: 'stdio', ...launch };
  const addArgs = [
    'mcp',
    'add-json',
    '--scope',
    'user',
    MCP_SERVER_NAME,
    JSON.stringify(codeEntry),
  ];
  const manual = `claude ${addArgs.slice(0, -1).join(' ')} '${JSON.stringify(codeEntry)}'`;
  const claudeBin = opts.claudeCode ? await rt.runner.which('claude') : null;
  if (!opts.claudeCode) {
    plan.hint(`Claude Code: ${manual}`);
  } else if (!claudeBin || /\.(cmd|bat|ps1)$/i.test(claudeBin)) {
    // No runnable `claude` (not installed as a CLI, or a Windows .cmd shim):
    // write the user-scope entry ourselves. Claude Code and the Code tab of
    // Claude Desktop read ~/.claude.json.
    const file = paths.claudeCodeConfig;
    if (
      opts.force ||
      (await pathExists(file)) ||
      (await pathExists(paths.claudeHome))
    ) {
      const { text } = upsertJsonMcpServer(
        await readJsonObject(file),
        MCP_SERVER_NAME,
        codeEntry,
      );
      await plan.write(
        file,
        text,
        `Claude Code MCP server "${MCP_SERVER_NAME}" (start a new Claude Code session)`,
      );
    } else {
      plan.hint(
        `Claude Code${claudeBin ? '' : ' not found'}; to add it run: ${manual}`,
      );
    }
  } else if (opts.dryRun) {
    plan.ran(`would run: ${manual}`);
  } else {
    await rt.runner.run(
      claudeBin,
      ['mcp', 'remove', '--scope', 'user', MCP_SERVER_NAME],
      { timeoutMs: 30_000 },
    );
    const result = await rt.runner.run(claudeBin, addArgs, {
      timeoutMs: 30_000,
    });
    if (result.error || result.status !== 0)
      plan.hint(`Claude Code registration failed; run: ${manual}`);
    else plan.ran(`claude mcp add-json --scope user ${MCP_SERVER_NAME}`);
  }
  if (opts.mode === 'remote')
    plan.hint(
      'Claude Code asks you to sign in to Grow the first time it uses the server (/mcp).',
    );

  if (opts.skills && pack) {
    await installSkills(
      plan,
      pack,
      'claude',
      'claude/skills/',
      paths.claudeSkillsDir,
    );
    plan.hint(
      'Claude Desktop / claude.ai skills: zip each folder of ~/.claude/skills/grow-* and upload it in Settings → Capabilities → Skills.',
    );
  } else if (opts.skills) {
    plan.skip('skills pack is not bundled with this build');
  }
  return {
    harness: 'claude',
    mode: opts.mode,
    dryRun: opts.dryRun,
    packVersion: pack?.manifest.version ?? null,
    actions: plan.actions,
  };
}

/**
 * TOML block for Codex's `[mcp_servers.grow]`.
 *
 * @param rt - Runtime.
 * @param opts - Options.
 */
export function codexTomlBlock(rt: Runtime, opts: ConnectOptions): string {
  const header = `[mcp_servers.${MCP_SERVER_NAME}]`;
  if (opts.mode === 'remote')
    return `${header}\nurl = ${tomlString(opts.mcpUrl)}\n`;
  const launch = proxyLaunch(rt, opts);
  const lines = [
    header,
    `command = ${tomlString(launch.command)}`,
    `args = [${launch.args.map(tomlString).join(', ')}]`,
  ];
  if (launch.env) {
    lines.push('', `[mcp_servers.${MCP_SERVER_NAME}.env]`);
    for (const [key, value] of Object.entries(launch.env))
      lines.push(`${key} = ${tomlString(value)}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Connects Codex (CLI, IDE extension and desktop share ~/.codex/config.toml),
 * installs skills and the AGENTS.md block.
 *
 * @param rt - Runtime.
 * @param paths - Harness paths.
 * @param opts - Options.
 * @param pack - Skills pack.
 */
export async function connectCodex(
  rt: Runtime,
  paths: HarnessPaths,
  opts: ConnectOptions,
  pack: SkillsPack | null,
): Promise<ConnectReport> {
  const plan = new Plan(opts.dryRun);
  const file = opts.configPath ?? paths.codexConfig;
  const { text, replaced } = upsertTomlTable(
    (await readTextIfExists(file)) ?? '',
    `mcp_servers.${MCP_SERVER_NAME}`,
    codexTomlBlock(rt, opts),
  );
  await plan.write(
    file,
    text,
    `${replaced ? 'replaced' : 'added'} [mcp_servers.${MCP_SERVER_NAME}]`,
  );
  if (opts.mode === 'remote')
    plan.hint(`Sign in from Codex: codex mcp login ${MCP_SERVER_NAME}`);
  if (opts.skills && pack) {
    await installSkills(
      plan,
      pack,
      'codex',
      'codex/skills/',
      paths.codexSkillsDir,
    );
    if (pack.manifest.harnesses.codex.files.includes('codex/AGENTS.md')) {
      const snippet = (await readPackFile(pack, 'codex/AGENTS.md')).toString(
        'utf8',
      );
      const merged = upsertMarkedBlock(
        (await readTextIfExists(paths.codexAgentsFile)) ?? '',
        snippet,
      );
      await plan.write(
        paths.codexAgentsFile,
        merged.text,
        `${merged.replaced ? 'updated' : 'added'} Grow Codes block`,
      );
    }
  } else if (opts.skills) {
    plan.skip('skills pack is not bundled with this build');
  }
  return {
    harness: 'codex',
    mode: opts.mode,
    dryRun: opts.dryRun,
    packVersion: pack?.manifest.version ?? null,
    actions: plan.actions,
  };
}

/**
 * Connects Antigravity (App 2.x and the Antigravity CLI): the MCP server in
 * `~/.gemini/config/mcp_config.json`, Grow skills in `~/.gemini/config/skills/`
 * and the always-on rules in `~/.gemini/config/rules/`; optionally the same
 * skills and rules in a project's `.agents/` folder.
 *
 * @param rt - Runtime.
 * @param paths - Harness paths.
 * @param opts - Options.
 * @param pack - Skills pack.
 */
export async function connectAntigravity(
  rt: Runtime,
  paths: HarnessPaths,
  opts: ConnectOptions,
  pack: SkillsPack | null,
): Promise<ConnectReport> {
  const plan = new Plan(opts.dryRun);
  const file = opts.configPath ?? paths.antigravityMcpConfig;
  const entry =
    opts.mode === 'remote'
      ? { serverUrl: opts.mcpUrl }
      : { ...proxyLaunch(rt, opts) };
  const { text } = upsertJsonMcpServer(
    await readJsonObject(file),
    MCP_SERVER_NAME,
    entry,
  );
  await plan.write(
    file,
    text,
    `Antigravity MCP server "${MCP_SERVER_NAME}" (restart Antigravity, then Authenticate in Plugins → Installed → MCP Servers)`,
  );
  if (
    !opts.configPath &&
    (await jsonHasMcpServer(paths.antigravityLegacyMcpConfig))
  ) {
    plan.hint(
      `Antigravity no longer reads this file; the "${MCP_SERVER_NAME}" entry in it can be removed`,
      paths.antigravityLegacyMcpConfig,
    );
  }
  if (opts.skills && pack) {
    await installAntigravityLayout(
      plan,
      pack,
      paths.antigravitySkillsDir,
      paths.antigravityRulesDir,
      'global',
    );
    const legacyRules = await readTextIfExists(
      paths.antigravityLegacyRulesFile,
    );
    if (legacyRules !== null) {
      const cleaned = removeMarkedBlock(legacyRules);
      if (cleaned.removed)
        await plan.write(
          paths.antigravityLegacyRulesFile,
          cleaned.text,
          'removed the old Grow rules block (now the grow-safety rule)',
        );
    }
    if (await hasGrowWorkflows(paths.antigravityLegacyWorkflowsDir)) {
      plan.hint(
        'Old Grow workflows (grow-*.md) from growcodes 0.4.2 or earlier are no longer used; the Grow skills replace them and these files can be deleted',
        paths.antigravityLegacyWorkflowsDir,
      );
    }
    if (opts.workspace) {
      const agentsDir = path.join(
        path.resolve(rt.cwd, opts.workspace),
        '.agents',
      );
      await installAntigravityLayout(
        plan,
        pack,
        path.join(agentsDir, 'skills'),
        path.join(agentsDir, 'rules'),
        'workspace',
      );
    }
  } else if (opts.skills) {
    plan.skip('skills pack is not bundled with this build');
  }
  return {
    harness: 'antigravity',
    mode: opts.mode,
    dryRun: opts.dryRun,
    packVersion: pack?.manifest.version ?? null,
    actions: plan.actions,
  };
}

/**
 * Installs the pack's Antigravity skills (`.agents/skills/<name>/…`) and
 * rules (`.agents/rules/<name>.md`) into a skills and a rules directory.
 *
 * @param plan - Plan.
 * @param pack - Skills pack.
 * @param skillsDir - Destination for skill folders.
 * @param rulesDir - Destination for rule files.
 * @param scope - `global` or `workspace`, for the action text.
 */
async function installAntigravityLayout(
  plan: Plan,
  pack: SkillsPack,
  skillsDir: string,
  rulesDir: string,
  scope: 'global' | 'workspace',
): Promise<void> {
  await installSkills(
    plan,
    pack,
    'antigravity',
    'antigravity/.agents/skills/',
    skillsDir,
  );
  const rules = pack.manifest.harnesses.antigravity.files
    .filter((rel) => rel.startsWith('antigravity/.agents/rules/'))
    .map((rel) => ({ rel, inner: path.posix.basename(rel) }));
  await installIntoExisting(plan, pack, rulesDir, rules, `${scope} rule`);
}

/**
 * Whether a JSON MCP config has the Grow server (unreadable = false).
 *
 * @param file - JSON file.
 */
async function jsonHasMcpServer(file: string): Promise<boolean> {
  try {
    const json = await readJsonObject(file);
    const servers = json?.mcpServers as Record<string, unknown> | undefined;
    return Boolean(servers && MCP_SERVER_NAME in servers);
  } catch {
    return false;
  }
}

/**
 * Whether a directory holds Grow workflow files (`grow-*.md`).
 *
 * @param dir - Directory.
 */
async function hasGrowWorkflows(dir: string): Promise<boolean> {
  try {
    const names = await fs.readdir(dir);
    return names.some((name) => /^grow-.*\.md$/.test(name));
  } catch {
    return false;
  }
}

/**
 * Writes pack files into a directory without removing other files there.
 *
 * @param plan - Plan (dry-run aware).
 * @param pack - Skills pack.
 * @param dest - Directory.
 * @param files - Files to write.
 * @param detail - Description.
 */
async function installIntoExisting(
  plan: Plan,
  pack: SkillsPack,
  dest: string,
  files: Array<{ rel: string; inner: string }>,
  detail: string,
): Promise<void> {
  for (const file of files) {
    const bytes = await readPackFile(pack, file.rel);
    await plan.write(
      path.join(dest, file.inner),
      bytes.toString('utf8'),
      detail,
    );
  }
}
