/**
 * Workflow commands: project workflows and runs (list, stop), the harness
 * node lease loop (next → claim → instructions → heartbeat → submit | fail |
 * release) and listening for work started in User Panel (`workflow wait`).
 */
import { flagBool, flagNumber, flagString } from '../args.js';
import { CliError, EXIT_CODES, usageError } from '../errors.js';
import {
  ConnectionMonitor,
  describeConnection,
  isOutage,
  reconnectDelay,
} from '../listen/connection.js';
import { waitForLeasesOnStream } from '../listen/wait.js';
import { answersSection } from '../listen/owner-questions.js';
import { longCall } from '../long-call.js';
import { renderTable } from '../output.js';
import {
  HARNESS_MAX_PARALLEL_LEASES,
  HARNESS_WAIT_TIMEOUT_SECONDS,
  type HarnessCreateSubtasksRequest,
  type HarnessCreateSubtasksResult,
  type HarnessSubtaskList,
  type HarnessSubtaskSpec,
  type HarnessClaimResult,
  type HarnessRunList,
  type HarnessRunSummary,
  type HarnessStopRunRequest,
  type HarnessStopRunResult,
  type HarnessWaitForWorkResult,
  type HarnessNodeToolCallRequest,
  type HarnessNodeToolCallResult,
  type HarnessLeaseStatus,
  type HarnessNodeInstructions,
  type HarnessNodeLease,
  type HarnessSubmitResult,
} from '../wire-types.js';
import { sendHeartbeat } from './auth.js';
import {
  FILE_FLAG,
  YES_FLAG,
  parseJson,
  readTextInput,
  requireArg,
  requireConfirm,
  seg,
} from './helpers.js';
import type { CommandContext, CommandDef } from './types.js';

/** A node tool may run 600 s; the server waits up to 630 s for its answer. */
const NODE_TOOL_TIMEOUT_MS = 645_000;

/** Lease statuses accepted by `workflow nodes --status`. */
export const LEASE_STATUSES: readonly HarnessLeaseStatus[] = [
  'claimable',
  'claimed',
  'accepted',
  'expired',
  'released',
  'failed',
  'cancelled',
  'fell_back',
];

/**
 * Normalises a list response (`[...]` or `{items:[...]}` / `{leases:[...]}`).
 *
 * @param value - API result.
 */
export function asLeaseList(value: unknown): HarnessNodeLease[] {
  if (Array.isArray(value)) return value as HarnessNodeLease[];
  const record = (value ?? {}) as Record<string, unknown>;
  const list = record.items ?? record.leases ?? record.nodes;
  return Array.isArray(list) ? (list as HarnessNodeLease[]) : [];
}

/**
 * Picks the next lease to work on: claimable, top-level before swarm
 * children of other parents, oldest first.
 *
 * @param leases - Leases.
 */
export function pickNextLease(
  leases: readonly HarnessNodeLease[],
): HarnessNodeLease | null {
  const claimable = leases.filter((lease) => lease.status === 'claimable');
  claimable.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return claimable[0] ?? null;
}

/**
 * Builds the submit body from file or stdin text.
 *
 * @param text - Output text.
 * @param format - `json`, `text`, or undefined (detect).
 */
export function submitBody(text: string, format?: string): { output: unknown } {
  if (format === 'text') return { output: text };
  try {
    return { output: JSON.parse(text) };
  } catch {
    if (format === 'json') throw usageError('Output is not valid JSON');
    return { output: text };
  }
}

/**
 * Path of a lease endpoint.
 *
 * @param ctx - Command context.
 * @param leaf - Path after `harness/nodes/`.
 */
export async function nodesPath(
  ctx: CommandContext,
  leaf = '',
): Promise<string> {
  return `projects/${seg(await ctx.projectId())}/harness/nodes${leaf ? `/${leaf}` : ''}`;
}

/**
 * Renders leases as a table.
 *
 * @param value - Lease list.
 */
function leaseTable(value: unknown): string {
  return renderTable(
    asLeaseList(value) as unknown as Record<string, unknown>[],
    ['leaseId', 'status', 'workflowName', 'nodeLabel', 'stepKey', 'attempt'],
  );
}

/** Longest stop reason the Platform accepts. */
export const STOP_REASON_MAX_CHARS = 200;

/** Pause after a wait that came back early with nothing, so `--loop` never spins. */
export const WAIT_MIN_PAUSE_MS = 2_000;

/**
 * Normalises a run list response (`{runs:[...]}`, `{items:[...]}` or `[...]`).
 *
 * @param value - API result.
 */
export function asRunList(value: unknown): HarnessRunSummary[] {
  if (Array.isArray(value)) return value as HarnessRunSummary[];
  const record = (value ?? {}) as Record<string, unknown>;
  const list = record.runs ?? record.items;
  return Array.isArray(list) ? (list as HarnessRunSummary[]) : [];
}

/**
 * Validates `--timeout` of `workflow wait`.
 *
 * @param value - Flag value.
 * @returns Seconds (default 50).
 */
export function waitTimeoutSeconds(value: number | undefined): number {
  if (value === undefined) return HARNESS_WAIT_TIMEOUT_SECONDS.default;
  if (
    !Number.isInteger(value) ||
    value < HARNESS_WAIT_TIMEOUT_SECONDS.min ||
    value > HARNESS_WAIT_TIMEOUT_SECONDS.max
  ) {
    throw usageError(
      `--timeout must be a whole number of seconds from ${HARNESS_WAIT_TIMEOUT_SECONDS.min} to ${HARNESS_WAIT_TIMEOUT_SECONDS.max}`,
    );
  }
  return value;
}

/**
 * Renders a wait result.
 *
 * @param value - Wait result.
 */
function renderWait(value: unknown): string {
  const result = (value ?? {}) as Partial<HarnessWaitForWorkResult> & {
    waits?: number;
    transport?: string;
    connected?: boolean;
  };
  if (result.connected === false)
    return 'Grow cannot be reached right now, for example because it restarts for a new version. Wait again with: growcodes workflow wait';
  const leases = asLeaseList(result.leases ?? []);
  const runs =
    result.transport === 'stream'
      ? 'live stream'
      : `${result.activeRuns ?? 0} active run(s), ${result.waitingForHarness ?? 0} waiting for a harness`;
  if (leases.length === 0)
    return `No work yet (${runs}). Wait again with: growcodes workflow wait`;
  const next = pickNextLease(leases) ?? leases[0];
  return [
    `Work is waiting (${runs}): ${leases.length} job(s)`,
    leaseTable(leases),
    '',
    leases.length > 1
      ? `Claim one with: growcodes workflow claim ${next.leaseId}  (or run them all at once: growcodes listen)`
      : `Claim it with: growcodes workflow claim ${next.leaseId}`,
  ].join('\n');
}

/**
 * Reads the sub-task list for `workflow subtasks create` (a JSON array or
 * `{subtasks: [...]}`).
 *
 * @param text - JSON text.
 */
export function parseSubtasks(text: string): HarnessSubtaskSpec[] {
  const value = parseJson(text, 'Sub-tasks');
  const list = Array.isArray(value)
    ? value
    : (value as { subtasks?: unknown } | null)?.subtasks;
  if (!Array.isArray(list) || list.length === 0)
    throw usageError(
      'Sub-tasks must be a non-empty JSON array (or {"subtasks": [...]})',
    );
  if (list.length > HARNESS_MAX_PARALLEL_LEASES)
    throw usageError(
      `At most ${HARNESS_MAX_PARALLEL_LEASES} sub-tasks per call`,
    );
  return list.map((item, index) => {
    const spec = item as Partial<HarnessSubtaskSpec> | null;
    if (
      !spec ||
      typeof spec.title !== 'string' ||
      !spec.title.trim() ||
      typeof spec.prompt !== 'string' ||
      !spec.prompt.trim()
    )
      throw usageError(
        `Sub-task ${index + 1} needs a non-empty "title" and "prompt"`,
      );
    if (spec.agentRole != null && typeof spec.agentRole !== 'string')
      throw usageError(`Sub-task ${index + 1}: "agentRole" must be text`);
    return spec as HarnessSubtaskSpec;
  });
}

/**
 * Renders a run table.
 *
 * @param value - Run list.
 */
function runTable(value: unknown): string {
  return renderTable(asRunList(value) as unknown as Record<string, unknown>[], [
    'executionId',
    'status',
    'workflowName',
    'stepKey',
    'startedAt',
    'waitingForHarness',
    'claimableLeases',
  ]);
}

/**
 * Lease action without a body other than `{}`.
 *
 * @param action - Path suffix.
 * @param summary - Help text.
 */
function simpleLeaseAction(
  action: 'heartbeat' | 'release',
  summary: string,
): CommandDef {
  return {
    path: ['workflow', action],
    summary,
    usage: `workflow ${action} <leaseId>`,
    maxArgs: 1,
    async run(ctx) {
      const leaseId = requireArg(ctx, 0, 'leaseId');
      const result = await ctx
        .api()
        .request('POST', await nodesPath(ctx, `${seg(leaseId)}/${action}`), {
          body: {},
        });
      ctx.out.result(
        result ?? { ok: true, leaseId },
        () =>
          `${action === 'release' ? 'Released' : 'Heartbeat sent for'} ${leaseId}.`,
      );
    },
  };
}

/** Workflow commands. */
export const workflowCommands: CommandDef[] = [
  {
    path: ['workflow', 'list'],
    summary: 'List project workflows and steps',
    usage: 'workflow list',
    async run(ctx) {
      ctx.out.result(
        await ctx
          .api()
          .request('GET', `projects/${seg(await ctx.projectId())}/workflows`),
      );
    },
  },
  {
    path: ['workflow', 'start'],
    summary:
      'Start a project step (--retry a failed run, --rerun a finished one)',
    usage: 'workflow start <stepKey> [--retry | --rerun]',
    maxArgs: 1,
    flags: {
      retry: {
        type: 'boolean',
        description: 'Retry the failed run of this step',
      },
      rerun: {
        type: 'boolean',
        description: 'Run the step again from the start',
      },
    },
    async run(ctx) {
      const stepKey = requireArg(ctx, 0, 'stepKey');
      const retry = flagBool(ctx.args.flags, 'retry');
      const rerun = flagBool(ctx.args.flags, 'rerun');
      if (retry && rerun) throw usageError('Use either --retry or --rerun');
      const action = retry ? 'retry' : rerun ? 'rerun' : 'start';
      ctx.out.result(
        await ctx
          .api()
          .request(
            'POST',
            `projects/${seg(await ctx.projectId())}/workflows/steps/${seg(stepKey)}/start`,
            {
              body: { action },
            },
          ),
      );
    },
  },
  {
    path: ['workflow', 'run'],
    summary: 'Show a workflow run',
    usage: 'workflow run <executionId>',
    maxArgs: 1,
    async run(ctx) {
      const executionId = requireArg(ctx, 0, 'executionId');
      ctx.out.result(
        await ctx
          .api()
          .request(
            'GET',
            `projects/${seg(await ctx.projectId())}/workflows/runs/${seg(executionId)}`,
          ),
      );
    },
  },
  {
    path: ['workflow', 'runs'],
    summary:
      'List the workflow runs of the project (--active: running ones only)',
    usage: 'workflow runs [--active] [--limit <n>]',
    flags: {
      active: {
        type: 'boolean',
        description: 'Only running, pending, paused or waiting runs',
      },
      limit: { type: 'number', description: 'How many runs (1-50)' },
    },
    async run(ctx) {
      const limit = flagNumber(ctx.args.flags, 'limit');
      if (
        limit !== undefined &&
        (!Number.isInteger(limit) || limit < 1 || limit > 50)
      )
        throw usageError('--limit must be a whole number from 1 to 50');
      const result = await ctx
        .api()
        .request<HarnessRunList>(
          'GET',
          `projects/${seg(await ctx.projectId())}/workflows/runs`,
          {
            query: {
              status: flagBool(ctx.args.flags, 'active') ? 'active' : 'recent',
              limit,
            },
          },
        );
      ctx.out.result(result, runTable);
    },
  },
  {
    path: ['workflow', 'stop'],
    summary: 'Stop a running workflow run (needs --yes)',
    usage: 'workflow stop <executionId> [--reason <text>] --yes',
    maxArgs: 1,
    details:
      'Stops the run and cancels its open harness leases. The owner can start the step again in User Panel\n' +
      'or with `growcodes workflow start`. Find the execution id with `growcodes workflow runs --active`.',
    flags: {
      ...YES_FLAG,
      reason: {
        type: 'string',
        description: `Why (at most ${STOP_REASON_MAX_CHARS} characters, kept in the audit log)`,
      },
    },
    async run(ctx) {
      const executionId = requireArg(ctx, 0, 'executionId');
      const reason = flagString(ctx.args.flags, 'reason')?.trim();
      if (reason !== undefined && reason.length > STOP_REASON_MAX_CHARS)
        throw usageError(
          `--reason must be at most ${STOP_REASON_MAX_CHARS} characters`,
        );
      requireConfirm(
        ctx,
        `This stops workflow run ${executionId} and cancels its open harness leases`,
      );
      const body: HarnessStopRunRequest = {
        confirm: true,
        ...(reason ? { reason } : {}),
      };
      const result = await ctx
        .api()
        .request<HarnessStopRunResult>(
          'POST',
          `projects/${seg(await ctx.projectId())}/workflows/runs/${seg(executionId)}/stop`,
          { body },
        );
      ctx.out.result(
        result ?? { executionId, status: 'cancelled' },
        () =>
          `Stopped ${executionId}${result?.status ? ` (${result.status})` : ''}.`,
      );
    },
  },
  {
    path: ['workflow', 'wait'],
    summary:
      'Wait until an AI step of the project waits for you (--loop: until work arrives)',
    usage: 'workflow wait [--timeout <seconds>] [--loop] [--max-waits <n>]',
    details:
      'Listens on the live event stream (or long-polls the Platform when the stream is not available) and\n' +
      'returns every claimable lease as one batch as soon as work appears, or after --timeout seconds\n' +
      `(${HARNESS_WAIT_TIMEOUT_SECONDS.min}-${HARNESS_WAIT_TIMEOUT_SECONDS.max}, default ${HARNESS_WAIT_TIMEOUT_SECONDS.default}). With --loop it keeps waiting until work arrives\n` +
      '(or --max-waits empty waits; stop it with Ctrl+C), also while Grow restarts or the network is away: it\n' +
      'connects again by itself and returns work that was opened in between. It never claims: claim with `growcodes workflow claim`,\n' +
      'or let `growcodes listen` claim and run every job with local agents.',
    flags: {
      timeout: {
        type: 'number',
        description: `Seconds per wait (${HARNESS_WAIT_TIMEOUT_SECONDS.min}-${HARNESS_WAIT_TIMEOUT_SECONDS.max}, default ${HARNESS_WAIT_TIMEOUT_SECONDS.default})`,
      },
      loop: {
        type: 'boolean',
        description: 'Keep waiting until work arrives',
      },
      'max-waits': {
        type: 'number',
        description: 'With --loop: stop after this many empty waits',
      },
      poll: {
        type: 'boolean',
        description: 'Long-poll only (do not use the event stream)',
      },
    },
    async run(ctx) {
      const timeoutSeconds = waitTimeoutSeconds(
        flagNumber(ctx.args.flags, 'timeout'),
      );
      const loop = flagBool(ctx.args.flags, 'loop');
      const maxWaits = flagNumber(ctx.args.flags, 'max-waits');
      if (
        maxWaits !== undefined &&
        (!Number.isInteger(maxWaits) || maxWaits < 1)
      )
        throw usageError('--max-waits must be a whole number of 1 or more');
      const projectId = await ctx.projectId();
      const path = await nodesPath(ctx, 'wait');
      const monitor = new ConnectionMonitor((name, data) =>
        ctx.out.info(describeConnection(name, data)),
      );
      const limitMs = !loop
        ? timeoutSeconds * 1000
        : maxWaits === undefined
          ? null
          : maxWaits * timeoutSeconds * 1000;
      await sendHeartbeat(ctx, projectId);
      const since = ctx.rt.now();
      if (!flagBool(ctx.args.flags, 'poll')) {
        const leases = await waitForLeasesOnStream({
          apiUrl: ctx.apiUrl,
          fetch: ctx.rt.fetch,
          tokens: ctx.session,
          projectId,
          timeoutMs: limitMs,
          monitor,
          probe: () => sendHeartbeat(ctx, projectId, undefined, 10_000),
        });
        if (leases) {
          const waits = loop
            ? Math.max(
                1,
                Math.ceil((ctx.rt.now() - since) / (timeoutSeconds * 1000)),
              )
            : 1;
          ctx.out.result(
            {
              leases,
              timedOut: leases.length === 0,
              waits,
              transport: 'stream',
              ...(monitor.lost ? { connected: false } : {}),
            },
            renderWait,
          );
          return;
        }
      }
      let waits = 0;
      let failures = 0;
      for (;;) {
        const started = ctx.rt.now();
        let result: HarnessWaitForWorkResult;
        try {
          result = await ctx
            .api()
            .request<HarnessWaitForWorkResult>('GET', path, {
              query: { timeoutSeconds },
              // The server holds the request for up to timeoutSeconds.
              timeoutMs: (timeoutSeconds + 30) * 1000,
            });
        } catch (error) {
          if (!isOutage(error)) throw error;
          monitor.failed(error);
          const pause = reconnectDelay(failures, Math.random, error);
          failures += 1;
          if (limitMs !== null && ctx.rt.now() + pause >= since + limitMs) {
            ctx.out.result(
              {
                leases: [],
                timedOut: true,
                waits: Math.max(1, waits),
                transport: 'poll',
                connected: false,
              },
              renderWait,
            );
            return;
          }
          await ctx.rt.sleep(pause);
          continue;
        }
        monitor.answered();
        failures = 0;
        waits += 1;
        const leases = asLeaseList(result?.leases ?? []);
        const done =
          leases.length > 0 ||
          !loop ||
          (maxWaits !== undefined && waits >= maxWaits);
        if (done) {
          ctx.out.result(
            {
              ...(result ?? {}),
              leases,
              timedOut: result?.timedOut ?? leases.length === 0,
              waits,
              transport: 'poll',
            },
            renderWait,
          );
          return;
        }
        ctx.out.info(
          `No work yet after ${waits} wait(s) (${result?.activeRuns ?? 0} active run(s)); waiting again. Ctrl+C stops.`,
        );
        const elapsed = ctx.rt.now() - started;
        if (elapsed < WAIT_MIN_PAUSE_MS)
          await ctx.rt.sleep(WAIT_MIN_PAUSE_MS - elapsed);
        if (waits % 5 === 0) await sendHeartbeat(ctx, projectId);
      }
    },
  },
  {
    path: ['workflow', 'nodes'],
    summary: 'List harness node leases',
    usage: 'workflow nodes [--status <status>]',
    flags: {
      status: {
        type: 'string',
        description: `One of ${LEASE_STATUSES.join(', ')}`,
      },
    },
    async run(ctx) {
      const status = flagString(ctx.args.flags, 'status');
      if (status && !LEASE_STATUSES.includes(status as HarnessLeaseStatus)) {
        throw usageError(
          `--status must be one of ${LEASE_STATUSES.join(', ')}`,
        );
      }
      ctx.out.result(
        await ctx
          .api()
          .request('GET', await nodesPath(ctx), { query: { status } }),
        leaseTable,
      );
    },
  },
  {
    path: ['workflow', 'next'],
    summary:
      'Show the next claimable node (--claim to claim it and print its instructions)',
    usage: 'workflow next [--claim]',
    flags: {
      claim: {
        type: 'boolean',
        description: 'Claim it and print the instructions',
      },
    },
    async run(ctx) {
      const projectId = await ctx.projectId();
      const leases = asLeaseList(
        await ctx.api().request('GET', await nodesPath(ctx), {
          query: { status: 'claimable' },
        }),
      );
      const next = pickNextLease(leases);
      if (!next) {
        ctx.out.result(
          { lease: null },
          () =>
            'No claimable nodes. Start a step in User Panel or with `growcodes workflow start`.',
        );
        return;
      }
      if (!flagBool(ctx.args.flags, 'claim')) {
        ctx.out.result(
          { lease: next },
          () =>
            `Next: ${next.leaseId}  ${next.workflowName} / ${next.nodeLabel}\nClaim it with: growcodes workflow claim ${next.leaseId}`,
        );
        return;
      }
      await sendHeartbeat(ctx, projectId);
      const claim = await ctx
        .api()
        .request<HarnessClaimResult>(
          'POST',
          await nodesPath(ctx, `${seg(next.leaseId)}/claim`),
          { body: {} },
        );
      const instructions = await ctx
        .api()
        .request<HarnessNodeInstructions>(
          'GET',
          await nodesPath(ctx, `${seg(next.leaseId)}/instructions`),
        );
      ctx.out.result({ ...claim, instructions });
    },
  },
  {
    path: ['workflow', 'claim'],
    summary: 'Claim a node lease',
    usage: 'workflow claim <leaseId>',
    maxArgs: 1,
    async run(ctx) {
      const leaseId = requireArg(ctx, 0, 'leaseId');
      await sendHeartbeat(ctx, await ctx.projectId());
      const claim = await ctx
        .api()
        .request<HarnessClaimResult>(
          'POST',
          await nodesPath(ctx, `${seg(leaseId)}/claim`),
          { body: {} },
        );
      ctx.out.result(
        claim,
        () =>
          `Claimed ${leaseId}. Send \`growcodes workflow heartbeat ${leaseId}\` every ${claim?.heartbeatIntervalSeconds ?? 60} s while working.`,
      );
    },
  },
  {
    path: ['workflow', 'instructions'],
    summary: 'Print the instructions of a claimed node',
    usage: 'workflow instructions <leaseId>',
    maxArgs: 1,
    async run(ctx) {
      const leaseId = requireArg(ctx, 0, 'leaseId');
      ctx.out.result(
        await ctx
          .api()
          .request('GET', await nodesPath(ctx, `${seg(leaseId)}/instructions`)),
        (value) => {
          const i = value as HarnessNodeInstructions;
          return [
            ...answersSection(i.ownerQuestions ?? []),
            '# System',
            i.systemPrompt,
            '',
            '# Task',
            i.userPrompt,
            '',
            '# Inputs',
            JSON.stringify(i.inputs ?? {}, null, 2),
            '',
            '# Output schema',
            i.outputSchema
              ? JSON.stringify(i.outputSchema, null, 2)
              : '(free text)',
            '',
            '# Node tools (growcodes workflow call-tool <leaseId> <tool> --args <json>)',
            ...((i.nodeTools ?? []).length
              ? i.nodeTools.map((t) => `- ${t.name}: ${t.description}`)
              : ['(none)']),
            '',
            `# Workspace: ${i.workspace?.target ?? '-'} ${i.workspace?.rootPath ?? ''}`,
            `# Checks: ${(i.postChecks ?? []).join('; ') || '-'}`,
            `# Skill: ${i.skillHint ?? '-'}`,
          ].join('\n');
        },
      );
    },
  },
  simpleLeaseAction('heartbeat', 'Keep a claimed lease alive'),
  {
    path: ['workflow', 'submit'],
    summary: 'Submit the node output (validated by the server)',
    usage:
      'workflow submit <leaseId> --file <output.json|-> [--format json|text]',
    maxArgs: 1,
    flags: {
      ...FILE_FLAG,
      format: { type: 'string', description: 'json or text (default: detect)' },
    },
    async run(ctx) {
      const leaseId = requireArg(ctx, 0, 'leaseId');
      const format = flagString(ctx.args.flags, 'format');
      if (format && !['json', 'text'].includes(format))
        throw usageError('--format must be json or text');
      const text = await readTextInput(
        ctx,
        flagString(ctx.args.flags, 'file'),
        'the node output',
      );
      const result = await ctx
        .api()
        .request<HarnessSubmitResult>(
          'POST',
          await nodesPath(ctx, `${seg(leaseId)}/submit`),
          {
            body: submitBody(text, format),
          },
        );
      if (result && result.accepted === false) {
        throw new CliError(
          'The server rejected the output; fix it and submit again (the lease stays claimed)',
          'node_output_invalid',
          EXIT_CODES.remote,
          {
            details: result.errors ?? [],
            traceId: ctx.api().lastTraceId,
          },
        );
      }
      ctx.out.result(
        result,
        () =>
          `Accepted.${result?.nextLeaseId ? ` Next lease: ${result.nextLeaseId}` : ''}`,
      );
    },
  },
  {
    path: ['workflow', 'fail'],
    summary: 'Give up on a node with a reason',
    usage: 'workflow fail <leaseId> --reason <text>',
    maxArgs: 1,
    flags: {
      reason: {
        type: 'string',
        description: 'Why the node cannot be completed',
      },
    },
    async run(ctx) {
      const leaseId = requireArg(ctx, 0, 'leaseId');
      const reason = flagString(ctx.args.flags, 'reason');
      if (!reason?.trim()) throw usageError('Provide --reason');
      const result = await ctx
        .api()
        .request('POST', await nodesPath(ctx, `${seg(leaseId)}/fail`), {
          body: { reason },
        });
      ctx.out.result(
        result ?? { failed: true, leaseId },
        () => `Marked ${leaseId} as failed.`,
      );
    },
  },
  simpleLeaseAction(
    'release',
    'Release a claimed lease so someone else can take it',
  ),
  {
    path: ['workflow', 'call-tool'],
    summary:
      "Call one of a claimed node's own tools (listed in its instructions)",
    usage: 'workflow call-tool <leaseId> <toolName> [--args <json|->]',
    maxArgs: 2,
    flags: {
      args: {
        type: 'string',
        description:
          'Tool arguments as a JSON object, or - for stdin (default {})',
      },
    },
    async run(ctx) {
      const leaseId = requireArg(ctx, 0, 'leaseId');
      const toolName = requireArg(ctx, 1, 'toolName');
      if (!/^[A-Za-z0-9_.-]{1,128}$/.test(toolName))
        throw usageError('Invalid tool name');
      const raw = flagString(ctx.args.flags, 'args');
      const text =
        raw === '-'
          ? await readTextInput(ctx, '-', 'the tool arguments')
          : (raw ?? '{}');
      const args = parseJson(text, 'Tool arguments');
      if (!args || typeof args !== 'object' || Array.isArray(args))
        throw usageError('Tool arguments must be a JSON object');
      const body: HarnessNodeToolCallRequest = {
        arguments: args as Record<string, unknown>,
      };
      const result = await longCall<HarnessNodeToolCallResult>(ctx, {
        tool: 'grow_call_node_tool',
        args: {
          projectId: await ctx.projectId(),
          leaseId,
          tool: toolName,
          ...body,
        },
        path: await nodesPath(ctx, `${seg(leaseId)}/tools/${seg(toolName)}`),
        body,
        timeoutMs: NODE_TOOL_TIMEOUT_MS,
      });
      if (result && result.ok === false) {
        throw new CliError(
          result.error?.message ?? 'The node tool failed',
          result.error?.code ?? 'node_tool_failed',
          EXIT_CODES.remote,
          {
            details: result.result,
            traceId: ctx.api().lastTraceId,
          },
        );
      }
      ctx.out.result(result);
    },
  },
  {
    path: ['workflow', 'subtasks'],
    summary:
      'Split a swarm lease you hold into sub-tasks, or list them with their results',
    usage:
      'workflow subtasks create <leaseId> --file <subtasks.json|-> | workflow subtasks list <leaseId>',
    maxArgs: 2,
    details:
      'create: a JSON array of {title, prompt, inputs?, outputSchema?, agentRole?} (at most 80 per\n' +
      'call, 200 per lease). agentRole is the role your instructions name for that worker, so Grow can\n' +
      'ask for its effort. Every sub-task becomes a lease other workers claim (for example the slots of\n' +
      '`growcodes listen`). list: the sub-tasks of the lease, their state and accepted outputs.\n' +
      'Only the holder of an OpenCode, agent or sandbox-agent lease can create sub-tasks.',
    flags: { ...FILE_FLAG },
    async run(ctx) {
      const action = requireArg(ctx, 0, 'create|list');
      const leaseId = requireArg(ctx, 1, 'leaseId');
      if (action !== 'create' && action !== 'list')
        throw usageError(
          'Use `workflow subtasks create` or `workflow subtasks list`',
        );
      const leafPath = await nodesPath(ctx, `${seg(leaseId)}/subtasks`);
      if (action === 'list') {
        const result = await ctx
          .api()
          .request<HarnessSubtaskList>('GET', leafPath);
        ctx.out.result(result, (value) => {
          const list = value as HarnessSubtaskList;
          const c = list?.counts;
          return [
            `${list?.subtasks?.length ?? 0} sub-task(s)${c ? `: ${c.open} open, ${c.accepted} accepted, ${c.failed} failed, ${c.cancelled} cancelled` : ''}`,
            renderTable(
              (list?.subtasks ?? []).map((s) => ({
                leaseId: s.lease.leaseId,
                status: s.lease.status,
                title: s.title,
                output: s.output,
              })),
              ['leaseId', 'status', 'title', 'output'],
            ),
          ].join('\n');
        });
        return;
      }
      const subtasks = parseSubtasks(
        await readTextInput(
          ctx,
          flagString(ctx.args.flags, 'file'),
          'the sub-tasks',
        ),
      );
      const body: HarnessCreateSubtasksRequest = { subtasks };
      const result = await ctx
        .api()
        .request<HarnessCreateSubtasksResult>('POST', leafPath, { body });
      ctx.out.result(result, (value) => {
        const created = (value as HarnessCreateSubtasksResult)?.subtasks ?? [];
        return [
          `Created ${created.length} sub-task(s) of ${leaseId}:`,
          leaseTable(created),
          '',
          `Collect the results with: growcodes workflow subtasks list ${leaseId}`,
        ].join('\n');
      });
    },
  },
];
