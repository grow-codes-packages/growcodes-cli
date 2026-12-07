/**
 * Stack lifecycle and service commands. Every command takes `--stack-id` for
 * projects with more than one stack (default: the project's main stack).
 */
import { flagNumber, flagString, type FlagSpec } from '../args.js';
import { usageError } from '../errors.js';
import { renderTable } from '../output.js';
import { YES_FLAG, requireArg, requireConfirm, seg } from './helpers.js';
import type { CommandContext, CommandDef } from './types.js';

/** Maximum log lines the Platform API returns. */
export const MAX_LOG_LINES = 500;

/** Stack service keys (same rule as the workspace `service:<key>` target). */
const SERVICE_KEY = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

/** UUID shape. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `--stack-id` flag. */
export const STACK_ID_FLAG: FlagSpec = {
  'stack-id': {
    type: 'string',
    description: 'Stack id (default: the project stack)',
  },
};

/**
 * Validates a stack service key.
 *
 * @param name - Service key.
 */
export function serviceName(name: string): string {
  if (!SERVICE_KEY.test(name)) {
    throw usageError(
      `Invalid service key "${name}" (lowercase letters, digits, ".", "_", "-"; max 64)`,
    );
  }
  return name;
}

/**
 * Validates a UUID flag value.
 *
 * @param value - Value or undefined.
 * @param flag - Flag name for errors.
 */
export function optionalUuid(
  value: string | undefined,
  flag: string,
): string | undefined {
  if (value === undefined) return undefined;
  if (!UUID.test(value.trim())) throw usageError(`--${flag} must be a UUID`);
  return value.trim().toLowerCase();
}

/**
 * `--stack-id` value.
 *
 * @param ctx - Command context.
 */
function stackId(ctx: CommandContext): string | undefined {
  return optionalUuid(flagString(ctx.args.flags, 'stack-id'), 'stack-id');
}

/**
 * Path prefix of the selected project.
 *
 * @param ctx - Command context.
 */
async function projectPath(ctx: CommandContext): Promise<string> {
  return `projects/${seg(await ctx.projectId())}`;
}

/**
 * Renders logs as plain text. The API returns
 * `{ lines: [{ timestamp, line }] }`; strings and `{message}` are tolerated.
 *
 * @param value - API result.
 */
export function renderLogs(value: unknown): string {
  if (typeof value === 'string') return value;
  const record = (value ?? {}) as Record<string, unknown>;
  if (Array.isArray(record.lines)) {
    return record.lines
      .map((entry) => {
        if (typeof entry === 'string') return entry;
        const e = (entry ?? {}) as {
          timestamp?: unknown;
          line?: unknown;
          message?: unknown;
        };
        const text =
          typeof e.line === 'string'
            ? e.line
            : typeof e.message === 'string'
              ? e.message
              : JSON.stringify(entry);
        return e.timestamp ? `${String(e.timestamp)}  ${text}` : text;
      })
      .join('\n');
  }
  return JSON.stringify(value, null, 2);
}

/**
 * Renders `{ services: [...] }` as a table.
 *
 * @param value - API result.
 */
export function renderServices(value: unknown): string {
  const record = (value ?? {}) as { services?: unknown; stackId?: unknown };
  const rows = Array.isArray(record.services)
    ? (record.services as Record<string, unknown>[])
    : Array.isArray(value)
      ? (value as Record<string, unknown>[])
      : [];
  return renderTable(rows, [
    'serviceKey',
    'status',
    'isHealthy',
    'readyReplicas',
    'restartCount',
  ]);
}

/** Stack commands. */
export const stackCommands: CommandDef[] = [
  {
    path: ['stack', 'status'],
    summary: 'Show the project stack status',
    usage: 'stack status [--stack-id <id>]',
    flags: STACK_ID_FLAG,
    async run(ctx) {
      ctx.out.result(
        await ctx.api().request('GET', `${await projectPath(ctx)}/stack`, {
          query: { stackId: stackId(ctx) },
        }),
      );
    },
  },
  {
    path: ['stack', 'start'],
    summary: 'Start the project stack',
    usage: 'stack start [--stack-id <id>]',
    flags: STACK_ID_FLAG,
    async run(ctx) {
      const id = stackId(ctx);
      const result = await ctx
        .api()
        .request('POST', `${await projectPath(ctx)}/stack/start`, {
          body: id ? { stackId: id } : {},
        });
      ctx.out.result(
        result ?? { started: true },
        () => 'Stack start requested.',
      );
    },
  },
  {
    path: ['stack', 'stop'],
    summary: 'Stop the project stack (needs --yes)',
    usage: 'stack stop --yes [--stack-id <id>]',
    flags: { ...YES_FLAG, ...STACK_ID_FLAG },
    async run(ctx) {
      requireConfirm(ctx, 'This stops every service of the project stack');
      const id = stackId(ctx);
      const result = await ctx
        .api()
        .request('POST', `${await projectPath(ctx)}/stack/stop`, {
          body: { confirm: true, ...(id ? { stackId: id } : {}) },
        });
      ctx.out.result(
        result ?? { stopped: true },
        () => 'Stack stop requested.',
      );
    },
  },
  {
    path: ['services'],
    summary: 'List stack services',
    usage: 'services [--stack-id <id>]',
    flags: STACK_ID_FLAG,
    async run(ctx) {
      ctx.out.result(
        await ctx.api().request('GET', `${await projectPath(ctx)}/services`, {
          query: { stackId: stackId(ctx) },
        }),
        renderServices,
      );
    },
  },
  {
    path: ['services', 'restart'],
    summary: 'Restart one stack service (needs --yes)',
    usage: 'services restart <service> --yes [--stack-id <id>]',
    maxArgs: 1,
    flags: { ...YES_FLAG, ...STACK_ID_FLAG },
    async run(ctx) {
      const service = serviceName(requireArg(ctx, 0, 'service'));
      requireConfirm(ctx, `This restarts ${service}`);
      const id = stackId(ctx);
      // The API's restart body is `{ stackId? }` only; confirmation is local (--yes).
      const result = await ctx
        .api()
        .request(
          'POST',
          `${await projectPath(ctx)}/services/${seg(service)}/restart`,
          {
            body: id ? { stackId: id } : {},
            timeoutMs: 300_000,
          },
        );
      ctx.out.result(
        result ?? { restarted: true },
        () => `Restarted ${service}.`,
      );
    },
  },
  {
    path: ['logs'],
    summary:
      'Print recent logs of a stack service (secrets redacted by the server)',
    usage: 'logs <service> [--lines <n≤500>] [--stack-id <id>]',
    maxArgs: 1,
    flags: {
      lines: {
        type: 'number',
        alias: 'n',
        description: 'Number of lines (default 200, max 500)',
      },
      ...STACK_ID_FLAG,
    },
    async run(ctx) {
      const service = serviceName(requireArg(ctx, 0, 'service'));
      const lines = flagNumber(ctx.args.flags, 'lines') ?? 200;
      if (!Number.isInteger(lines) || lines < 1 || lines > MAX_LOG_LINES) {
        throw usageError(
          `--lines must be an integer between 1 and ${MAX_LOG_LINES}`,
        );
      }
      const result = await ctx
        .api()
        .request(
          'GET',
          `${await projectPath(ctx)}/services/${seg(service)}/logs`,
          {
            query: { lines, stackId: stackId(ctx) },
          },
        );
      ctx.out.result(result, renderLogs);
    },
  },
];
