/**
 * `growcodes doctor`: checks the local setup and connectivity.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { inspectApps, type AppStatus } from '../connect/apps.js';
import { locatePack } from '../connect/skills-pack.js';
import { MCP_SERVER_NAME } from '../constants.js';
import { pathExists, readJsonObject, readTextIfExists } from '../fs-utils.js';
import { clientHeaders } from '../http.js';
import { renderTable } from '../output.js';
import { VERSION } from '../version.js';
import { harnessPathsFor } from './connect.js';
import type { CommandContext, CommandDef, SettingSource } from './types.js';
import { compareVersions } from './update.js';

/** One doctor finding. */
export interface DoctorCheck {
  check: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
}

/** Result of probing one public endpoint. */
export interface ProbeResult {
  url: string;
  status: number | null;
  ok: boolean;
  error?: string;
}

/** One app as `doctor --json` reports it. */
export interface DoctorApp extends AppStatus {
  /** True when the installed skills are the bundled version or newer; null when none are installed. */
  skillsUpToDate: boolean | null;
}

/** `growcodes doctor --json` output. */
export interface DoctorReport {
  ok: boolean;
  cliVersion: string;
  nodeVersion: string;
  config: {
    file: string;
    apiUrl: string;
    mcpUrl: string;
    apiUrlSource: SettingSource;
    mcpUrlSource: SettingSource;
  };
  reachability: { api: ProbeResult; mcp: ProbeResult };
  loggedIn: boolean;
  /** Skills pack version bundled with this CLI. */
  skillsPackVersion: string | null;
  apps: DoctorApp[];
  checks: DoctorCheck[];
}

/**
 * Whether the running Node.js is supported.
 *
 * @param version - `process.versions.node`.
 */
export function nodeVersionOk(version: string): boolean {
  return Number(version.split('.')[0]) >= 22;
}

/**
 * Probes a URL without credentials.
 *
 * @param ctx - Command context.
 * @param url - URL.
 */
async function probe(ctx: CommandContext, url: string): Promise<ProbeResult> {
  try {
    const response = await ctx.rt.fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json', ...clientHeaders() },
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel().catch(() => undefined);
    return { url, status: response.status, ok: response.status === 200 };
  } catch (error) {
    return {
      url,
      status: null,
      ok: false,
      error: (error as Error)?.message ?? 'network error',
    };
  }
}

/**
 * URLs of the OAuth protected resource metadata of an MCP endpoint: the
 * server root first, then the RFC 9728 path-suffixed form.
 *
 * @param mcpUrl - MCP endpoint.
 */
export function protectedResourceUrls(mcpUrl: string): string[] {
  const url = new URL(mcpUrl);
  const root = `${url.origin}/.well-known/oauth-protected-resource`;
  const suffix = url.pathname.replace(/\/+$/, '');
  return suffix ? [root, `${root}${suffix}`] : [root];
}

/**
 * Probes the MCP server: its protected resource metadata, else the endpoint.
 *
 * @param ctx - Command context.
 */
async function probeMcp(ctx: CommandContext): Promise<ProbeResult> {
  let urls: string[];
  try {
    urls = protectedResourceUrls(ctx.mcpUrl);
  } catch {
    return {
      url: ctx.mcpUrl,
      status: null,
      ok: false,
      error: 'invalid MCP URL',
    };
  }
  let first: ProbeResult | null = null;
  for (const url of urls) {
    const result = await probe(ctx, url);
    if (result.ok) return result;
    first ??= result;
    if (result.status === null) return result;
  }
  const endpoint = await probe(ctx, ctx.mcpUrl);
  return endpoint.status === null ? endpoint : { ...first!, ok: false };
}

/**
 * Extracts the proxy command configured for `grow` in a harness config.
 *
 * @param file - Config file.
 * @param kind - Config format (`json`, `json-servers`, `opencode` or `toml`).
 */
async function configuredCommand(
  file: string,
  kind: 'json' | 'json-servers' | 'opencode' | 'toml',
): Promise<{ present: boolean; command: string | null }> {
  if (kind === 'json' || kind === 'json-servers') {
    const doc = await readJsonObject(file).catch(() => null);
    const key = kind === 'json-servers' ? 'servers' : 'mcpServers';
    const entry = (
      doc?.[key] as Record<string, { command?: unknown }> | undefined
    )?.[MCP_SERVER_NAME];
    return {
      present: Boolean(entry),
      command: typeof entry?.command === 'string' ? entry.command : null,
    };
  }
  if (kind === 'opencode') {
    const doc = await readJsonObject(file).catch(() => null);
    const mcp = doc?.mcp as Record<string, unknown> | undefined;
    if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)) {
      return { present: false, command: null };
    }
    const nested = mcp.servers as Record<string, unknown> | undefined;
    const raw =
      mcp[MCP_SERVER_NAME] ??
      (nested && typeof nested === 'object' && !Array.isArray(nested)
        ? nested[MCP_SERVER_NAME]
        : undefined);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { present: false, command: null };
    }
    const cmd = (raw as { command?: unknown }).command;
    const command =
      Array.isArray(cmd) && typeof cmd[0] === 'string'
        ? cmd[0]
        : typeof cmd === 'string'
          ? cmd
          : null;
    return { present: true, command };
  }
  const text = (await readTextIfExists(file)) ?? '';
  const start = text.search(
    new RegExp(`^\\[mcp_servers\\.${MCP_SERVER_NAME}\\]`, 'm'),
  );
  if (start < 0) return { present: false, command: null };
  const command = /^command\s*=\s*"((?:[^"\\]|\\.)*)"/m.exec(text.slice(start));
  return {
    present: true,
    command: command ? JSON.parse(`"${command[1]}"`) : null,
  };
}

/**
 * Runs all checks.
 *
 * @param ctx - Command context.
 */
export async function runDoctor(ctx: CommandContext): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  /** Records one finding. */
  const add = (
    check: string,
    status: DoctorCheck['status'],
    detail: string,
  ): void => {
    checks.push({ check, status, detail });
  };
  add(
    'node',
    nodeVersionOk(process.versions.node) ? 'ok' : 'fail',
    `Node.js ${process.versions.node} (needs ≥ 22)`,
  );

  try {
    await fs.mkdir(ctx.configDir, { recursive: true, mode: 0o700 });
    const probeFile = path.join(ctx.configDir, `.doctor-${process.pid}`);
    await fs.writeFile(probeFile, 'ok', { mode: 0o600 });
    await fs.rm(probeFile, { force: true });
    add('config dir', 'ok', ctx.configDir);
  } catch {
    add('config dir', 'fail', `${ctx.configDir} is not writable`);
  }

  const backend = await ctx.tokens.preferredBackend();
  add(
    'token store',
    backend === 'file' ? 'warn' : 'ok',
    backend === 'file' ? 'no OS keychain found; using a 0600 file' : backend,
  );

  const credential = await ctx.session.credential().catch(() => null);
  if (!credential)
    add(
      'login',
      'warn',
      'not logged in: needed for growcodes project commands, not for your app (run `growcodes login`)',
    );
  else {
    const expired =
      credential.expiresAt &&
      Date.parse(credential.expiresAt) < ctx.rt.now() &&
      !credential.refreshToken;
    add(
      'login',
      expired ? 'fail' : 'ok',
      `${credential.kind}${ctx.session.fromEnvironment ? ' (from GROWCODES_TOKEN)' : ''}`,
    );
  }

  const meta = await probe(
    ctx,
    `${ctx.apiUrl}/.well-known/oauth-authorization-server`,
  );
  add(
    'api',
    meta.status === 200 ? 'ok' : meta.status ? 'warn' : 'fail',
    meta.status
      ? `${ctx.apiUrl} → HTTP ${meta.status}`
      : `${ctx.apiUrl} unreachable`,
  );

  if (credential) {
    try {
      const whoami = await ctx.api().request<{
        access?: { allowed?: boolean; blockedReasons?: string[] };
      }>('GET', 'harness/whoami');
      const access = whoami?.access;
      add(
        'access',
        access?.allowed === false ? 'fail' : 'ok',
        access?.allowed === false
          ? `blocked: ${(access.blockedReasons ?? []).join(', ')}`
          : 'harness access allowed',
      );
    } catch (error) {
      add('access', 'fail', (error as Error).message);
    }
  }

  const mcp = await probeMcp(ctx);
  add(
    'mcp',
    mcp.ok ? 'ok' : mcp.status ? 'warn' : 'fail',
    mcp.ok
      ? `${ctx.mcpUrl} (${mcp.url} → HTTP 200)`
      : mcp.status
        ? `${ctx.mcpUrl}: no OAuth metadata (${mcp.url} → HTTP ${mcp.status})`
        : `${ctx.mcpUrl} unreachable`,
  );

  const paths = await harnessPathsFor(ctx.rt);
  const pack = await locatePack(ctx.rt.packageRoot).catch(() => null);
  const bundled = pack?.manifest.version ?? null;
  const apps: DoctorApp[] = (await inspectApps(ctx.rt, paths)).map((app) => ({
    ...app,
    skillsUpToDate:
      app.skillsVersion === null
        ? null
        : bundled === null || compareVersions(app.skillsVersion, bundled) >= 0,
  }));
  const detectedClients = new Set(
    apps.filter((app) => app.detected).map((app) => app.client),
  );

  for (const [name, file, kind] of [
    ['claude desktop', paths.claudeDesktopConfig, 'json'],
    ['codex', paths.codexConfig, 'toml'],
    ['antigravity', paths.antigravityMcpConfig, 'json'],
  ] as const) {
    const { present, command } = await configuredCommand(file, kind);
    if (!present) {
      add(
        name,
        'warn',
        `not connected (growcodes connect ${name.split(' ')[0]})`,
      );
    } else if (
      command &&
      path.isAbsolute(command) &&
      !(await pathExists(command))
    ) {
      add(
        name,
        'fail',
        `configured command is missing: ${command} (re-run growcodes connect)`,
      );
    } else {
      add(name, 'ok', file);
    }
  }

  for (const [client, candidates] of [
    ['opencode', [[paths.opencodeConfig, 'opencode']]],
    [
      'copilot',
      [
        [paths.copilotMcpConfig, 'json'],
        [paths.vscodeMcpConfig, 'json-servers'],
      ],
    ],
    ['windsurf', [[paths.windsurfMcpConfig, 'json']]],
    ['pi', [[paths.piMcpConfig, 'json']]],
    ['kilo', [[paths.kiloConfig, 'opencode']]],
    ['cline', [[paths.clineMcpConfig, 'json']]],
    ['roo', [[paths.rooMcpConfig, 'json']]],
  ] as const) {
    let foundFile: string | null = null;
    let foundCommand: string | null = null;
    for (const [file, kind] of candidates) {
      const res = await configuredCommand(file, kind);
      if (res.present) {
        foundFile = file;
        foundCommand = res.command;
        break;
      }
    }
    if (foundFile) {
      if (
        foundCommand &&
        path.isAbsolute(foundCommand) &&
        !(await pathExists(foundCommand))
      ) {
        add(
          client,
          'fail',
          `configured command is missing: ${foundCommand} (re-run growcodes connect ${client})`,
        );
      } else {
        add(client, 'ok', foundFile);
      }
    } else if (detectedClients.has(client)) {
      add(client, 'warn', `not connected (growcodes connect ${client})`);
    }
  }

  for (const app of apps.filter((entry) => entry.detected)) {
    if (app.skillsVersion === null)
      add(
        `skills ${app.client}`,
        'warn',
        `no Grow skills installed (growcodes setup --client ${app.client})`,
      );
    else if (app.skillsUpToDate === false)
      add(
        `skills ${app.client}`,
        'warn',
        `v${app.skillsVersion} installed, v${bundled} available (growcodes setup --client ${app.client})`,
      );
    else add(`skills ${app.client}`, 'ok', `v${app.skillsVersion}`);
  }

  return {
    ok: !checks.some((c) => c.status === 'fail'),
    cliVersion: VERSION,
    nodeVersion: process.versions.node,
    config: {
      file: ctx.config.file,
      apiUrl: ctx.apiUrl,
      mcpUrl: ctx.mcpUrl,
      apiUrlSource: ctx.urlSources.apiUrl,
      mcpUrlSource: ctx.urlSources.mcpUrl,
    },
    reachability: {
      api: meta,
      mcp,
    },
    loggedIn: Boolean(credential),
    skillsPackVersion: bundled,
    apps,
    checks,
  };
}

/**
 * Plain-text doctor report.
 *
 * @param report - Report.
 */
export function renderDoctor(report: DoctorReport): string {
  return [
    `growcodes ${report.cliVersion}, Node.js ${report.nodeVersion}, skills pack ${report.skillsPackVersion ? `v${report.skillsPackVersion}` : 'not bundled'}`,
    `API ${report.config.apiUrl} (${report.config.apiUrlSource}), MCP ${report.config.mcpUrl} (${report.config.mcpUrlSource})`,
    '',
    renderTable(report.checks as unknown as Record<string, unknown>[], [
      'check',
      'status',
      'detail',
    ]),
  ].join('\n');
}

/** Doctor command. */
export const doctorCommands: CommandDef[] = [
  {
    path: ['doctor'],
    summary:
      'Check node, login, keychain, API/MCP reachability, harness configs and skills',
    usage: 'doctor',
    details:
      'Exit code 0 when nothing failed (warnings allowed), 1 otherwise. --json adds the CLI and Node.js versions, the configured URLs and where they came from, API/MCP reachability and the installed skills version per app.',
    async run(ctx) {
      const report = await runDoctor(ctx);
      ctx.out.result(report, (value) => renderDoctor(value as DoctorReport));
      return report.ok ? 0 : 1;
    },
  },
];
