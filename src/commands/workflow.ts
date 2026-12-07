/**
 * Workflow commands: project workflows and the harness node lease loop
 * (next → claim → instructions → heartbeat → submit | fail | release).
 */
import { flagBool, flagString } from '../args.js';
import { CliError, EXIT_CODES, usageError } from '../errors.js';
import { renderTable } from '../output.js';
import type {
  HarnessClaimResult,
  HarnessNodeToolCallRequest,
  HarnessNodeToolCallResult,
  HarnessLeaseStatus,
  HarnessNodeInstructions,
  HarnessNodeLease,
  HarnessSubmitResult,
} from '../wire-types.js';
import { sendHeartbeat } from './auth.js';
import {
  FILE_FLAG,
  parseJson,
  readTextInput,
  requireArg,
  seg,
} from './helpers.js';
import type { CommandContext, CommandDef } from './types.js';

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
async function nodesPath(ctx: CommandContext, leaf = ''): Promise<string> {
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
      const result = await ctx
        .api()
        .request<HarnessNodeToolCallResult>(
          'POST',
          await nodesPath(ctx, `${seg(leaseId)}/tools/${seg(toolName)}`),
          { body },
        );
      if (result && result.ok === false) {
        throw new CliError(
          result.error?.message ?? 'The node tool failed',
          result.error?.code ?? 'node_tool_failed',
          EXIT_CODES.remote,
          {
            details: result.result,
          },
        );
      }
      ctx.out.result(result);
    },
  },
];
