/**
 * `growcodes doctor`: checks the local setup and connectivity.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { MCP_SERVER_NAME } from '../constants.js';
import { pathExists, readJsonObject, readTextIfExists } from '../fs-utils.js';
import { clientHeaders } from '../http.js';
import { renderTable } from '../output.js';
import { harnessPathsFor } from './connect.js';
import type { CommandContext, CommandDef } from './types.js';

/** One doctor finding. */
export interface DoctorCheck {
  check: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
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
async function probe(
  ctx: CommandContext,
  url: string,
): Promise<{ status: number | null; error?: string }> {
  try {
    const response = await ctx.rt.fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json', ...clientHeaders() },
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status };
  } catch (error) {
    return {
      status: null,
      error: (error as Error)?.message ?? 'network error',
    };
  }
}

/**
 * Extracts the proxy command configured for `grow` in a harness config.
 *
 * @param file - Config file.
 * @param kind - json or toml.
 */
async function configuredCommand(
  file: string,
  kind: 'json' | 'toml',
): Promise<{ present: boolean; command: string | null }> {
  if (kind === 'json') {
    const doc = await readJsonObject(file).catch(() => null);
    const entry = (
      doc?.mcpServers as Record<string, { command?: string }> | undefined
    )?.[MCP_SERVER_NAME];
    return { present: Boolean(entry), command: entry?.command ?? null };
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
export async function runDoctor(ctx: CommandContext): Promise<DoctorCheck[]> {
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
    add('login', 'fail', 'not logged in (run `growcodes login`)');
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

  const mcp = await probe(ctx, ctx.mcpUrl);
  add(
    'mcp',
    mcp.status ? 'ok' : 'fail',
    mcp.status
      ? `${ctx.mcpUrl} → HTTP ${mcp.status}`
      : `${ctx.mcpUrl} unreachable`,
  );

  const paths = await harnessPathsFor(ctx.rt);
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
  return checks;
}

/** Doctor command. */
export const doctorCommands: CommandDef[] = [
  {
    path: ['doctor'],
    summary:
      'Check node, login, keychain, API/MCP reachability and harness configs',
    usage: 'doctor',
    async run(ctx) {
      const checks = await runDoctor(ctx);
      ctx.out.result(
        { ok: !checks.some((c) => c.status === 'fail'), checks },
        (value) =>
          renderTable(
            (value as { checks: DoctorCheck[] }).checks as unknown as Record<
              string,
              unknown
            >[],
            ['check', 'status', 'detail'],
          ),
      );
      return checks.some((c) => c.status === 'fail') ? 1 : 0;
    },
  },
];
