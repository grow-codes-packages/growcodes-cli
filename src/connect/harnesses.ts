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
  frontmatterValue,
  stripFrontmatter,
  tomlString,
  upsertJsonMcpServer,
  upsertMarkedBlock,
  upsertTomlTable,
  wrapMarkedBlock,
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
    plan.hint(
      `Claude Code${claudeBin ? '' : ' not found on PATH'}; to add it run: ${manual}`,
    );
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
 * Connects Antigravity: mcp_config.json, global workflows, always-on rules in
 * ~/.gemini/GEMINI.md, and optionally the full `.agent/` layout in a project.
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
    `Antigravity MCP server "${MCP_SERVER_NAME}" (refresh in Manage MCP Servers)`,
  );
  if (opts.skills && pack) {
    const files = pack.manifest.harnesses.antigravity.files;
    const workflows = files.filter((rel) =>
      rel.startsWith('antigravity/.agent/workflows/'),
    );
    const rules = files.filter((rel) =>
      rel.startsWith('antigravity/.agent/rules/'),
    );
    await installIntoExisting(
      plan,
      pack,
      paths.antigravityWorkflowsDir,
      workflows.map((rel) => ({ rel, inner: path.posix.basename(rel) })),
      'global workflow',
    );
    const alwaysOn: string[] = [];
    for (const rel of rules) {
      const body = (await readPackFile(pack, rel)).toString('utf8');
      if (frontmatterValue(body, 'trigger') === 'always_on')
        alwaysOn.push(stripFrontmatter(body));
    }
    if (alwaysOn.length) {
      const block = wrapMarkedBlock(
        alwaysOn.join('\n\n'),
        pack.manifest.version,
      );
      const merged = upsertMarkedBlock(
        (await readTextIfExists(paths.antigravityRulesFile)) ?? '',
        block,
      );
      await plan.write(
        paths.antigravityRulesFile,
        merged.text,
        `${merged.replaced ? 'updated' : 'added'} always-on Grow rules`,
      );
    }
    if (opts.workspace) {
      const agentDir = path.join(
        path.resolve(rt.cwd, opts.workspace),
        '.agent',
      );
      for (const sub of ['rules', 'workflows']) {
        const subFiles = files
          .filter((rel) => rel.startsWith(`antigravity/.agent/${sub}/`))
          .map((rel) => ({ rel, inner: path.posix.basename(rel) }));
        if (subFiles.length)
          await installIntoExisting(
            plan,
            pack,
            path.join(agentDir, sub),
            subFiles,
            `workspace ${sub}`,
          );
      }
    } else {
      plan.hint(
        'For all Grow rules in a project, run: growcodes connect antigravity --workspace <project-folder>',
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
