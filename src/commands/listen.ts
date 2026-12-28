/**
 * `growcodes listen`: receive Grow AI work over a live event stream and run up
 * to 20 jobs at once, each with its own local agent (Codex, Claude Code or a
 * custom command) that uses the Grow tools through `growcodes mcp`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { flagBool, flagNumber, flagString } from '../args.js';
import { ENV } from '../constants.js';
import { CliError, EXIT_CODES, errorLine, usageError } from '../errors.js';
import {
  LISTEN_AGENTS,
  buildAgentPlan,
  splitArgs,
  type ListenAgent,
  type McpLaunch,
} from '../listen/agents.js';
import {
  EFFORT_LEVELS,
  argsSetEffort,
  claudeEffortLevels,
  codexEffortLevels,
  codexModel,
  type EffortLevel,
} from '../listen/effort.js';
import {
  Listener,
  defaultWorkdir,
  type ListenReporter,
  type ListenerState,
} from '../listen/scheduler.js';
import {
  ConnectionMonitor,
  describeConnection,
  isOutage,
} from '../listen/connection.js';
import { HarnessEventStream, abortableSleep } from '../listen/sse.js';
import { harnessPaths } from '../paths.js';
import { redactSecrets, redactValue } from '../redact.js';
import { sendHeartbeat } from './auth.js';
import type { CommandContext, CommandDef } from './types.js';

/** Default number of jobs run at once. */
export const LISTEN_DEFAULT_CONCURRENCY = 8;

/**
 * Most jobs run at once. Every job is a full local agent with its own helper
 * programs; far more of them filled the memory of real computers.
 */
export const LISTEN_MAX_CONCURRENCY = 20;

/**
 * Validates `--concurrency`. More than the maximum is accepted and lowered,
 * so commands written for older versions keep working.
 *
 * @param value - Flag value.
 */
export function listenConcurrency(value: number | undefined): number {
  if (value === undefined) return LISTEN_DEFAULT_CONCURRENCY;
  if (!Number.isInteger(value) || value < 1)
    throw usageError(
      `--concurrency must be a whole number from 1 to ${LISTEN_MAX_CONCURRENCY}`,
    );
  return Math.min(value, LISTEN_MAX_CONCURRENCY);
}

/**
 * Picks the agent: `--agent`, else custom when `--exec` is given, else Codex
 * or Claude Code, whichever is installed.
 *
 * @param ctx - Command context.
 */
async function resolveAgent(ctx: CommandContext): Promise<ListenAgent> {
  const flag = flagString(ctx.args.flags, 'agent');
  const exec = flagString(ctx.args.flags, 'exec');
  if (flag !== undefined && !LISTEN_AGENTS.includes(flag as ListenAgent))
    throw usageError(`--agent must be one of ${LISTEN_AGENTS.join(', ')}`);
  if (exec !== undefined && flag !== undefined && flag !== 'custom')
    throw usageError('--exec works only with --agent custom');
  if (flag === 'custom' && !exec?.trim())
    throw usageError('--agent custom needs --exec "<command>"');
  if (flag) return flag as ListenAgent;
  if (exec?.trim()) return 'custom';
  for (const agent of ['codex', 'claude'] as const)
    if (await ctx.rt.runner.which(agent)) return agent;
  throw usageError(
    'Neither `codex` nor `claude` is on PATH. Install one, or run your own agent with --agent custom --exec "<command>".',
  );
}

/** Longest wait for an agent's `--help` or model list. */
const PROBE_TIMEOUT = { timeoutMs: 15_000 };

/**
 * Output of a program on PATH, or null when it could not be run or failed.
 * npm's `.cmd` shims on Windows go through cmd.exe, with constant arguments
 * and only when the path has no character that cmd.exe would interpret.
 *
 * @param ctx - Command context.
 * @param command - Program name.
 * @param args - Constant arguments.
 */
async function probe(
  ctx: CommandContext,
  command: string,
  args: string[],
): Promise<string | null> {
  const file = (await ctx.rt.runner.which(command)) ?? command;
  const shim = ctx.rt.platform === 'win32' && /\.(cmd|bat)$/i.test(file);
  if (shim && /[&|<>^()%!"]/.test(file)) return null;
  const result = await (shim
    ? ctx.rt.runner.run('cmd.exe', ['/d', '/c', file, ...args], PROBE_TIMEOUT)
    : ctx.rt.runner.run(file, args, PROBE_TIMEOUT));
  return result.status === 0 && !result.error ? result.stdout : null;
}

/**
 * Effort levels the local agent supports, asked once when the listener starts.
 * Nothing is asked when the effort is not passed as a flag anyway (custom
 * agent, or `--agent-args` that set one).
 *
 * @param ctx - Command context.
 * @param agent - Agent.
 * @param options - `--model`, parsed `--agent-args`, and where warnings go.
 */
async function resolveEffortLevels(
  ctx: CommandContext,
  agent: ListenAgent,
  options: {
    model?: string;
    agentArgs?: string[];
    warn(message: string): void;
  },
): Promise<readonly EffortLevel[]> {
  if (agent === 'custom' || argsSetEffort(agent, options.agentArgs))
    return EFFORT_LEVELS;
  if (agent === 'claude') {
    const help = await probe(ctx, 'claude', ['--help']);
    const levels = claudeEffortLevels(help ?? '');
    if (levels.length === 0)
      options.warn(
        help === null
          ? 'Could not check whether `claude` supports --effort. Jobs run with its own effort, not the one set in Grow.'
          : 'This version of Claude Code has no --effort. Jobs run with its own effort, not the one set in Grow. Update Claude Code to use it.',
      );
    return levels;
  }
  const config = await fs
    .readFile(harnessPaths(ctx.rt).codexConfig, 'utf8')
    .catch(() => null);
  return codexEffortLevels(
    await probe(ctx, 'codex', ['debug', 'models']),
    codexModel({ ...options, config }),
  );
}

/**
 * Effort part of the `started` line: what the agent was started with, and the
 * requested effort when that is something else.
 *
 * @param data - Details of the `started` event.
 */
function describeEffort(data: Record<string, unknown>): string {
  const { effort, requestedEffort } = data;
  if (!requestedEffort) return '';
  if (effort === requestedEffort) return `, effort ${String(effort)}`;
  if (effort)
    return `, effort ${String(effort)}; ${String(requestedEffort)} requested`;
  return data.agent === 'custom'
    ? `, effort ${String(requestedEffort)} requested`
    : `, effort ${String(requestedEffort)} requested but not passed`;
}

/**
 * Text for one listener event.
 *
 * @param name - Event name.
 * @param data - Details.
 */
export function describeListenEvent(
  name: string,
  data: Record<string, unknown>,
): string {
  const lease = String(data.leaseId ?? '');
  switch (name) {
    case 'listening':
      return `Listening for Grow work (${String(data.transport)}) on ${
        Array.isArray(data.projectIds)
          ? `project ${(data.projectIds as string[]).join(', ')}`
          : 'all your projects'
      }. Ctrl+C stops.`;
    case 'claimed':
      return `Claimed ${lease}: ${String(data.workflow ?? '')} / ${String(data.node ?? '')}`;
    case 'started':
      return `Started ${String(data.agent)} for ${lease} (pid ${String(data.pid ?? '-')}${describeEffort(data)})`;
    case 'accepted':
      return `Done ${lease}: output accepted`;
    case 'failed':
      return `Failed ${lease}: the agent stopped without submitting${data.dir ? ` (log: ${path.join(String(data.dir), 'agent.log')})` : ''}`;
    case 'lost':
      return `Lost ${lease}: cancelled, expired or taken back; stopping its agent`;
    case 'released':
      return `Released ${lease}`;
    case 'waiting_for_owner':
      return `${lease} is waiting for your answer in the User Panel`;
    case 'waiting_for_owner_ended':
      return `${lease} goes on: no question is open any more`;
    case 'question_in_chat':
      return `${lease}: the agent asked in its own chat; starting it again so it asks in the User Panel`;
    case 'connection_lost':
    case 'connection_back':
      return describeConnection(name, data);
    case 'fallback':
      return `Event stream not available; long-polling instead.`;
    case 'stopping':
      return data.force
        ? 'Stopping the agents and releasing their leases…'
        : `Stopping: no new work; waiting for ${String(data.running ?? 0)} running job(s).${
            data.waitingForOwner
              ? ` Releasing ${String(data.waitingForOwner)} job(s) that wait for your answer; the question stays in the User Panel.`
              : ''
          } Ctrl+C again stops them.`;
    case 'claim_failed':
      return `Claim failed in ${String(data.projectId)}: ${errorLine(data)}`;
    case 'heartbeat_failed':
      return `Heartbeat failed in ${String(data.projectId)}: ${errorLine(data)}`;
    case 'warning':
      return `Warning: ${String(data.message)}`;
    case 'error':
      return `Error${lease ? ` (${lease})` : ''}: ${errorLine(data)}`;
    default:
      return `${name} ${JSON.stringify(data)}`;
  }
}

/**
 * Status line text.
 *
 * @param state - Counters.
 */
export function statusLine(state: ListenerState): string {
  return `growcodes listen · ${state.mode} · ${state.busy}/${state.capacity} busy · ${state.waiting} waiting${
    state.waitingForOwner
      ? ` · ${state.waitingForOwner} waiting for your answer in the User Panel`
      : ''
  } · ${state.accepted} done · ${state.failed} failed`;
}

/**
 * Reporter: JSON lines on stdout with --json, else log lines on stderr plus a
 * live status line when the terminal is interactive.
 *
 * @param ctx - Command context.
 */
function createReporter(ctx: CommandContext): ListenReporter {
  const json = ctx.out.json;
  const live = !json && ctx.rt.io.stdoutIsTTY;
  const clear = live ? '\r\x1b[2K' : '';
  let last = '';
  return {
    event(name, data) {
      if (json) {
        ctx.rt.io.stdout.write(
          `${JSON.stringify({ event: name, at: new Date(ctx.rt.now()).toISOString(), ...(redactValue(data) as object) })}\n`,
        );
        return;
      }
      ctx.rt.io.stderr.write(
        `${clear}${redactSecrets(describeListenEvent(name, data))}\n${live ? last : ''}`,
      );
    },
    status(state) {
      if (!live) return;
      last = statusLine(state);
      ctx.rt.io.stderr.write(`${clear}${last}`);
    },
  };
}

/**
 * Project ids the login can use (long-poll fallback with --all).
 *
 * @param ctx - Command context.
 */
async function listProjectIds(ctx: CommandContext): Promise<string[]> {
  const rows = await ctx.api().request<unknown>('GET', 'projects');
  const list = Array.isArray(rows)
    ? rows
    : ((rows as { items?: unknown[] })?.items ?? []);
  return list
    .map((row) => (row as { id?: unknown })?.id)
    .filter((id): id is string => typeof id === 'string');
}

/**
 * Environment for child agents (strings only).
 *
 * @param ctx - Command context.
 */
function childEnvironment(ctx: CommandContext): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(ctx.rt.env))
    if (typeof value === 'string') env[key] = value;
  env[ENV.apiUrl] = ctx.apiUrl;
  env[ENV.mcpUrl] = ctx.mcpUrl;
  return env;
}

/** Listen command. */
export const listenCommands: CommandDef[] = [
  {
    path: ['listen'],
    summary:
      'Receive Grow AI work live and run up to 20 jobs at once with local agents',
    usage:
      'listen [--project <id> | --all] [--concurrency <1-20>] [--agent codex|claude|custom] [--exec "<cmd>"] [--workdir <dir>] [--once] [--dry-run] [--json]',
    details: [
      'Opens the harness event stream (long-polls when it is not available), claims claimable',
      'leases in batches up to the free slots, and starts one local agent per lease in',
      '<workdir>/<leaseId>/ (PROMPT.md, instructions.json, mcp.json, agent.log). Each agent gets the',
      'Grow tools through `growcodes mcp`, reads its instructions, works and submits. The listener',
      'keeps every lease alive with one batch heartbeat, stops an agent whose lease was cancelled,',
      'and fails a lease whose agent exited without submitting.',
      '',
      'Agents: codex (`codex exec`), claude (`claude -p`), or custom: --exec "<command>" gets the',
      'prompt on stdin and GROW_LEASE_ID, GROW_PROJECT_ID, GROW_API_URL, GROW_MCP_URL.',
      'Without --agent it uses codex or claude, whichever is installed.',
      'Permissions (no prompts, confined to the job folder): codex runs with -s workspace-write,',
      "approval_policy='never' and the Grow tools approved; claude with --permission-mode dontAsk and",
      'only mcp__grow__* plus Read/Edit/Write under the job folder allowed. --agent-args "<flags>"',
      'replaces these permission flags (keep the Grow tools allowed). The question tool of Claude Code',
      'is always off (--disallowedTools AskUserQuestion).',
      '',
      'Questions: an agent asks you in the User Panel, never in its own chat. A job that waits for your',
      'answer takes no slot. When its agent has ended, it is started again with your answer.',
      '',
      'Effort: when the project owner chose an effort in Grow, each job starts with it: codex gets',
      "-c model_reasoning_effort='<effort>', claude gets --effort <effort>, lowered to what the",
      'model or installed version supports; a custom agent gets GROW_REQUESTED_EFFORT. An effort in',
      '--agent-args wins. Without a choice in Grow the agent uses its own effort.',
      '',
      'Swarm sub-tasks get priority; leases that are not sub-tasks use at most',
      'concurrency - ceil(concurrency / 4) slots so sub-tasks always find a free slot.',
      'With --concurrency 1 the one slot takes either, so sub-tasks cannot run in parallel.',
      '',
      'When Grow restarts or the network is away, the listener connects again by itself (pauses of 1 to',
      '30 seconds, no limit) and takes work that was opened in between. Running agents keep running.',
      '',
      'Ctrl+C: stop claiming, release leases that have not started or wait for your answer, let running',
      'agents finish.',
      'Ctrl+C again: stop the agents and release their leases.',
    ].join('\n'),
    flags: {
      all: {
        type: 'boolean',
        description: 'Listen on every project this login may use',
      },
      concurrency: {
        type: 'number',
        description: `Jobs at once (1-${LISTEN_MAX_CONCURRENCY}, default ${LISTEN_DEFAULT_CONCURRENCY})`,
      },
      agent: {
        type: 'string',
        description: 'codex, claude or custom (default: the one installed)',
      },
      exec: {
        type: 'string',
        description: 'Custom agent command line (prompt on stdin)',
      },
      model: {
        type: 'string',
        description: 'Model for codex or claude agents',
      },
      'agent-args': {
        type: 'string',
        description:
          'Replace the default permission flags of codex or claude (one quoted string)',
      },
      workdir: {
        type: 'string',
        description: 'Folder for the job folders (default <config dir>/listen)',
      },
      once: {
        type: 'boolean',
        description: 'Exit after the first batch of jobs finished',
      },
      'keep-files': {
        type: 'boolean',
        description: 'Keep the job folders of accepted jobs too',
      },
      'dry-run': {
        type: 'boolean',
        description: 'Show what would run; claim nothing',
      },
    },
    async run(ctx) {
      const all = flagBool(ctx.args.flags, 'all');
      if (all && flagString(ctx.args.flags, 'project'))
        throw usageError('Use either --project or --all');
      const wanted = flagNumber(ctx.args.flags, 'concurrency');
      const concurrency = listenConcurrency(wanted);
      if (wanted !== undefined && wanted > concurrency)
        ctx.rt.io.stderr.write(
          `Note: --concurrency ${wanted} lowered to ${concurrency}, the most local agents at once.\n`,
        );
      const agent = await resolveAgent(ctx);
      const exec = flagString(ctx.args.flags, 'exec');
      const model = flagString(ctx.args.flags, 'model');
      if (model !== undefined && !/^[A-Za-z0-9._:/-]{1,100}$/.test(model))
        throw usageError('Invalid --model');
      const agentArgsText = flagString(ctx.args.flags, 'agent-args');
      let agentArgs: string[] | undefined;
      if (agentArgsText !== undefined) {
        if (agent === 'custom')
          throw usageError(
            '--agent-args works only with --agent codex or claude',
          );
        try {
          agentArgs = splitArgs(agentArgsText);
        } catch (error) {
          throw usageError((error as Error).message);
        }
      }
      const projectIds = all ? null : [await ctx.projectId()];
      const workdirFlag = flagString(ctx.args.flags, 'workdir');
      const workdir = workdirFlag
        ? path.resolve(ctx.rt.cwd, workdirFlag)
        : defaultWorkdir(ctx.configDir);
      const mcp: McpLaunch = {
        command: ctx.rt.execPath,
        args: [
          ctx.rt.scriptPath,
          'mcp',
          '--api-url',
          ctx.apiUrl,
          '--mcp-url',
          ctx.mcpUrl,
        ],
        // Non-secret settings so the proxy finds this sign-in; Codex gets the
        // same names through env_vars, Claude through its MCP config.
        env: Object.fromEntries(
          [
            ['GROWCODES_CONFIG_DIR', ctx.configDir],
            ['GROWCODES_TOKEN_STORE', ctx.rt.env.GROWCODES_TOKEN_STORE],
          ].filter((entry): entry is [string, string] => Boolean(entry[1])),
        ),
      };
      if (flagBool(ctx.args.flags, 'dry-run')) {
        const sample = path.join(workdir, '<leaseId>');
        const plan = buildAgentPlan(agent, {
          dir: sample,
          prompt: '',
          mcp,
          mcpConfigFile: path.join(sample, 'mcp.json'),
          exec,
          model,
          agentArgs,
          env: {},
        });
        const installed =
          agent === 'custom' ? null : await ctx.rt.runner.which(agent);
        ctx.out.result(
          {
            dryRun: true,
            projectIds,
            concurrency,
            agent,
            agentFound: agent === 'custom' ? null : Boolean(installed),
            command: plan.command,
            args: plan.args,
            promptOnStdin: true,
            workdir,
            mcp,
          },
          () =>
            [
              `Would listen on ${projectIds ? `project ${projectIds[0]}` : 'all your projects'} and run up to ${concurrency} job(s) at once.`,
              `Agent: ${agent}${agent !== 'custom' && !installed ? ' (NOT FOUND on PATH)' : ''}`,
              `Per job: ${[plan.command, ...plan.args].join(' ')}  (prompt on stdin)`,
              'Effort: as set in Grow for each job (none set: the agent decides)',
              `Job folders: ${workdir}`,
              'Nothing was claimed.',
            ].join('\n'),
        );
        return;
      }
      if (agent !== 'custom' && !(await ctx.rt.runner.which(agent)))
        throw usageError(`\`${agent}\` is not on PATH`);
      const spawner = ctx.rt.agentSpawner;
      if (!spawner)
        throw new CliError(
          'Starting local agents is not supported here',
          'unsupported',
          EXIT_CODES.usage,
        );
      // Fails early (exit 3) when not logged in; waits when Grow is away.
      await ctx.session.getToken().catch((error: unknown) => {
        if (!isOutage(error)) throw error;
      });
      const reporter = createReporter(ctx);
      const effortLevels = await resolveEffortLevels(ctx, agent, {
        model,
        agentArgs,
        warn: (message) => reporter.event('warning', { message }),
      });
      const monitor = new ConnectionMonitor((name, data) =>
        reporter.event(name, data),
      );
      const events = new HarnessEventStream({
        apiUrl: ctx.apiUrl,
        fetch: ctx.rt.fetch,
        tokens: ctx.session,
        projectIds,
        monitor,
        probe: () => sendHeartbeat(ctx, projectIds?.[0], undefined, 10_000),
        log: (message, traceId) =>
          reporter.event('error', { message, ...(traceId ? { traceId } : {}) }),
      });
      const listener = new Listener({
        api: ctx.api(),
        events,
        monitor,
        spawner,
        projectIds,
        listProjects: () => listProjectIds(ctx),
        concurrency,
        agent,
        exec,
        model,
        agentArgs,
        effortLevels,
        workdir,
        once: flagBool(ctx.args.flags, 'once'),
        keepJobFiles: flagBool(ctx.args.flags, 'keep-files'),
        removeDir: (dir) => fs.rm(dir, { recursive: true, force: true }),
        mcp,
        childEnv: childEnvironment(ctx),
        apiUrl: ctx.apiUrl,
        mcpUrl: ctx.mcpUrl,
        reporter,
        sessionHeartbeat: async (busy) => {
          await sendHeartbeat(ctx, projectIds?.[0], {
            capacity: concurrency,
            busy,
          });
        },
        sleep: abortableSleep,
      });
      const unsubscribe = ctx.rt.onInterrupt?.(() => listener.stop());
      let summary;
      try {
        summary = await listener.run();
      } finally {
        unsubscribe?.();
        if (!ctx.out.json && ctx.rt.io.stdoutIsTTY)
          ctx.rt.io.stderr.write('\r\x1b[2K');
      }
      if (ctx.out.json)
        ctx.rt.io.stdout.write(
          `${JSON.stringify({ event: 'summary', ...summary })}\n`,
        );
      else
        ctx.rt.io.stderr.write(
          `Stopped listening: ${summary.accepted} done, ${summary.failed} failed, ${summary.lost} lost, ${summary.released} released.\n`,
        );
      return summary.failed + summary.lost > 0 &&
        flagBool(ctx.args.flags, 'once')
        ? EXIT_CODES.remote
        : EXIT_CODES.ok;
    },
  },
];
