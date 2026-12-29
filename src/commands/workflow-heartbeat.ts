/**
 * Life signals of claimed jobs (GRO-3415, GRO-3421): `workflow heartbeat`
 * once or as one loop, with progress for the User Panel, and `workflow held`,
 * the jobs this connection holds now.
 */
import fs from 'node:fs/promises';
import { flagBool, flagNumber, flagString } from '../args.js';
import { CliError, EXIT_CODES, errorFacts, usageError } from '../errors.js';
import {
  LifeSignalLoop,
  endedWords,
  lostLine,
  type LoopEnd,
} from '../life-signal/loop.js';
import { LeaseNotes } from '../life-signal/notes.js';
import { findApp } from '../life-signal/parent.js';
import type { JobProgress } from '../life-signal/progress.js';
import { renderTable } from '../output.js';
import { readAllBytes } from '../runtime.js';
import {
  HARNESS_MAX_PARALLEL_LEASES,
  type HarnessHeartbeatBatchResult,
  type HarnessNodeLease,
  type HarnessSubtaskList,
} from '../wire-types.js';
import { localPath, requireArg, seg } from './helpers.js';
import type { CommandContext, CommandDef } from './types.js';
import { asLeaseList, nodesPath } from './workflow.js';

/**
 * Interval of a job that this computer did not claim (seconds). Grow never
 * asks for a shorter one than 20 s for the shortest allowed time limit.
 */
const UNKNOWN_INTERVAL_SECONDS = 20;

/** Minutes without a sign of work after which a loop ends. */
const NO_WORK_MINUTES = { min: 5, max: 1440, default: 30 };

/** Projects read at the same time by `workflow held`. */
const HELD_CONCURRENCY = 4;

/** Most pages of claimed jobs read per project. */
const HELD_PAGES_MAX = 10;

/**
 * Validates a whole-number flag.
 *
 * @param ctx - Command context.
 * @param name - Flag.
 * @param min - Smallest value.
 * @param max - Largest value.
 */
function wholeNumber(
  ctx: CommandContext,
  name: string,
  min: number,
  max: number,
): number | undefined {
  const value = flagNumber(ctx.args.flags, name);
  if (
    value !== undefined &&
    (!Number.isInteger(value) || value < min || value > max)
  )
    throw usageError(`--${name} must be a whole number from ${min} to ${max}`);
  return value;
}

/**
 * Reports of `--message` and `--progress-file`.
 *
 * @param ctx - Command context.
 * @param leaseIds - Jobs of the command.
 */
async function readReports(
  ctx: CommandContext,
  leaseIds: readonly string[],
): Promise<JobProgress[]> {
  const message = flagString(ctx.args.flags, 'message');
  const file = flagString(ctx.args.flags, 'progress-file');
  if (file === undefined && message === undefined) return [];
  // Loaded only here: the schema library would slow down every command.
  const { decodeText, parseProgress } =
    await import('../life-signal/progress.js');
  if (file === undefined) return parseProgress('{}', leaseIds, message);
  let bytes: Buffer;
  try {
    bytes =
      file === '-'
        ? await readAllBytes(ctx.rt.io.stdin)
        : await fs.readFile(localPath(ctx, file));
  } catch {
    throw usageError(`Cannot read ${file}`);
  }
  return parseProgress(decodeText(bytes), leaseIds, message);
}

/**
 * Sends one life signal now.
 *
 * @param ctx - Command context.
 * @param leaseIds - Jobs.
 */
async function signalOnce(
  ctx: CommandContext,
  leaseIds: readonly string[],
): Promise<number | void> {
  const reports = await readReports(ctx, leaseIds);
  if (leaseIds.length === 1) {
    const path = await nodesPath(ctx, `${seg(leaseIds[0])}/heartbeat`);
    let result: unknown;
    for (const body of reports.length
      ? reports.map(({ progress }) => ({ progress }))
      : [{}])
      result = await ctx.api().request('POST', path, { body });
    ctx.out.result(
      result ?? { ok: true, leaseId: leaseIds[0] },
      () => `Heartbeat sent for ${leaseIds[0]}.`,
    );
    return;
  }
  const result = await ctx
    .api()
    .request<HarnessHeartbeatBatchResult>(
      'POST',
      await nodesPath(ctx, 'heartbeat-batch'),
      { body: { leaseIds } },
    );
  // Grow would show a report in the batch at the first job that is still
  // held, so each one goes to its own job.
  for (const { leaseId, progress } of reports)
    if (result.ok.includes(leaseId))
      await ctx
        .api()
        .request('POST', await nodesPath(ctx, `${seg(leaseId)}/heartbeat`), {
          body: { progress },
        });
  ctx.out.result(result, () =>
    [
      `Heartbeat sent for ${result.ok.length} of ${leaseIds.length} jobs.`,
      ...result.lost.map(lostLine),
    ].join('\n'),
  );
  return result.lost.length ? EXIT_CODES.remote : EXIT_CODES.ok;
}

/**
 * The one line a loop ends with.
 *
 * @param end - Result of the loop.
 * @param minutes - Limit without a sign of work.
 */
function endLine(end: LoopEnd, minutes: number): string {
  const held = end.held.join(', ');
  switch (end.reason) {
    case 'ended': {
      const lost = end.ended.filter((job) => job.status !== 'accepted');
      if (!lost.length && end.ended.length > 1)
        return `Life signals ended: all ${end.ended.length} jobs are done (accepted).`;
      if (lost.length === 1) return `Life signals ended. ${lostLine(lost[0])}`;
      return `Life signals ended: ${(lost.length ? lost : end.ended).map((job) => `job ${endedWords(job)}`).join(', ')}.`;
    }
    case 'no_work':
      return `Life signals stopped: no sign of work on ${held} for ${minutes} minutes. If you still work on it, start this command again; otherwise Grow gives the job back soon.`;
    case 'app_gone':
      return `Life signals stopped: the app that started this command is gone. Still claimed: ${held}.`;
    case 'replaced':
      return 'Life signals stopped here: a newer `workflow heartbeat --loop` sends them now.';
    case 'interrupted':
      return `Life signals stopped. Still claimed: ${held}. Release what you do not finish: growcodes workflow release <leaseId>`;
  }
}

/**
 * Keeps jobs alive until they end.
 *
 * @param ctx - Command context.
 * @param leaseIds - Jobs.
 */
async function signalLoop(
  ctx: CommandContext,
  leaseIds: readonly string[],
): Promise<number> {
  const { flags } = ctx.args;
  if (flagString(flags, 'message') !== undefined)
    throw usageError(
      'With --loop the message comes from --progress-file, so that it can change',
    );
  const minutes =
    wholeNumber(
      ctx,
      'no-work-minutes',
      NO_WORK_MINUTES.min,
      NO_WORK_MINUTES.max,
    ) ?? NO_WORK_MINUTES.default;
  const file = flagString(flags, 'progress-file');
  if (file === '-')
    throw usageError('--loop needs a real --progress-file, not stdin');
  const notes = new LeaseNotes(ctx.configDir);
  const seconds =
    wholeNumber(ctx, 'interval', 10, 3600) ??
    (await notes.interval(leaseIds)) ??
    UNKNOWN_INTERVAL_SECONDS;
  const warn = (line: string): void => ctx.out.info(line);
  if (file !== undefined) {
    const exists = await fs.stat(localPath(ctx, file)).then(
      () => true,
      () => false,
    );
    if (exists) await readReports(ctx, leaseIds);
    else warn(`${file} does not exist yet; it is read as soon as it is there.`);
  }

  // Looked up beside the first life signal: it takes seconds on Windows.
  let app: number | null = null;
  void findApp(ctx.rt).then(
    (pid) => (app = pid),
    () => undefined,
  );
  const loop = new LifeSignalLoop({
    api: ctx.api(),
    nodesPath: await nodesPath(ctx),
    projectId: await ctx.projectId(),
    leaseIds,
    intervalMs: seconds * 1000,
    noWorkMs: minutes * 60_000,
    notes,
    progress:
      file === undefined
        ? undefined
        : new (await import('../life-signal/progress-file.js')).ProgressFile(
            localPath(ctx, file),
            leaseIds,
            warn,
          ),
    appGone: () => app !== null && ctx.rt.processAlive?.(app) === false,
    now: ctx.rt.now,
    sleep: ctx.rt.sleep,
    warn,
  });
  const unsubscribe = ctx.rt.onInterrupt?.(() => loop.stop());
  let end: LoopEnd;
  try {
    end = await loop.run();
  } finally {
    unsubscribe?.();
    // Never end in the middle of renewing the sign-in.
    await ctx.session.settled();
    ctx.rt.exitWithin?.(3_000);
  }
  ctx.out.result(end, () => endLine(end, minutes));
  const lost = end.ended.some((job) => job.status !== 'accepted');
  return lost || end.reason === 'no_work' ? EXIT_CODES.remote : EXIT_CODES.ok;
}

/** Who asks: the parts of `harness/whoami` that identify a lease holder. */
interface Caller {
  userId?: string;
  credentialId?: string;
  harnessConnectionId?: string | null;
}

/**
 * Whether the caller holds a job, by the rule of the Platform: the same
 * connection, or the same credential when there is no connection.
 *
 * @param lease - Claimed job.
 * @param caller - Caller.
 */
export function isHeldBy(lease: HarnessNodeLease, caller: Caller): boolean {
  const { holder } = lease;
  if (!holder || holder.userId !== caller.userId) return false;
  if (holder.harnessConnectionId)
    return holder.harnessConnectionId === caller.harnessConnectionId;
  return (
    !caller.harnessConnectionId && holder.credentialId === caller.credentialId
  );
}

/** One job in the answer of `workflow held`. */
interface HeldJob {
  leaseId: string;
  projectId: string;
  projectName: string | null;
  workflowName: string;
  stepKey: string | null;
  nodeLabel: string;
  parentLeaseId: string | null;
  claimedAt: string | null;
  lastHeartbeatAt: string | null;
  expiresAt: string | null;
  /** Null for a job without sub-tasks or when they cannot be read. */
  subtasks: HarnessSubtaskList['counts'] | null;
}

/**
 * Jobs of one project that the caller holds, main jobs first.
 *
 * @param ctx - Command context.
 * @param project - Project.
 * @param caller - Caller.
 */
async function heldInProject(
  ctx: CommandContext,
  project: { id: string; name: string | null },
  caller: Caller,
): Promise<HeldJob[]> {
  const path = `projects/${seg(project.id)}/harness/nodes`;
  const leases: HarnessNodeLease[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < HELD_PAGES_MAX; page += 1) {
    const answer = await ctx
      .api()
      .request<{ nextCursor?: string | null }>('GET', path, {
        query: { status: 'claimed', limit: 100, cursor },
      });
    leases.push(
      ...asLeaseList(answer).filter((lease) => isHeldBy(lease, caller)),
    );
    cursor = answer?.nextCursor ?? undefined;
    if (!cursor) break;
  }
  leases.sort((a, b) => Number(!!a.parentLeaseId) - Number(!!b.parentLeaseId));
  const jobs: HeldJob[] = [];
  for (const lease of leases) {
    const counts = lease.parentLeaseId
      ? null
      : await ctx
          .api()
          .request<HarnessSubtaskList>(
            'GET',
            `${path}/${seg(lease.leaseId)}/subtasks`,
          )
          .then(
            (list) => (list.subtasks?.length ? list.counts : null),
            () => null,
          );
    jobs.push({
      leaseId: lease.leaseId,
      projectId: project.id,
      projectName: project.name,
      workflowName: lease.workflowName,
      stepKey: lease.stepKey,
      nodeLabel: lease.nodeLabel,
      parentLeaseId: lease.parentLeaseId,
      claimedAt: lease.claimedAt,
      lastHeartbeatAt: lease.lastHeartbeatAt,
      expiresAt: lease.expiresAt,
      subtasks: counts,
    });
  }
  return jobs;
}

/**
 * A time span in short words.
 *
 * @param ms - Milliseconds (negative counts as 0).
 */
export function shortSpan(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return `${Math.floor(Math.max(0, ms) / 1000)} s`;
  if (minutes < 120) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`;
}

/**
 * Text of `workflow held`.
 *
 * @param jobs - Jobs.
 * @param now - Clock.
 */
function renderHeld(jobs: readonly HeldJob[], now: number): string {
  if (!jobs.length)
    return 'This connection (the sign-in of growcodes) holds no job now. Jobs claimed over MCP with another sign-in are not listed.';
  const next = jobs[0];
  const go = `${next.leaseId} --project ${next.projectId}`;
  return [
    renderTable(
      jobs.map((job) => ({
        leaseId: job.leaseId,
        project: job.projectName ?? job.projectId,
        step: job.stepKey ?? job.workflowName,
        job: `${job.parentLeaseId ? 'sub-task: ' : ''}${job.nodeLabel}`,
        'sub-tasks': job.subtasks
          ? `${job.subtasks.open} open, ${job.subtasks.accepted} done, ${job.subtasks.failed + job.subtasks.cancelled} ended`
          : '-',
        'last signal': job.lastHeartbeatAt
          ? `${shortSpan(now - Date.parse(job.lastHeartbeatAt))} ago`
          : '-',
        'time left': job.expiresAt
          ? shortSpan(Date.parse(job.expiresAt) - now)
          : '-',
      })),
      [
        'leaseId',
        'project',
        'step',
        'job',
        'sub-tasks',
        'last signal',
        'time left',
      ],
    ),
    '',
    `Go on with one, without claim or release: growcodes workflow heartbeat ${go}, then growcodes workflow instructions ${go}`,
  ].join('\n');
}

/** Commands for the life signals of claimed jobs. */
export const lifeSignalCommands: CommandDef[] = [
  {
    path: ['workflow', 'heartbeat'],
    summary: 'Keep claimed leases alive (--loop: until they end)',
    usage:
      'workflow heartbeat <leaseId> [<leaseId> …] [--loop] [--progress-file <json>] [--message <text>]',
    maxArgs: HARNESS_MAX_PARALLEL_LEASES,
    details:
      'Without --loop: one life signal now. With --loop: ONE silent process for all jobs of a project. Start it\n' +
      'once in the background instead of a timer. For more jobs start it again with all lease ids: the new one\n' +
      'takes the place of the old one. The life signal of a sub-task also counts for its parent job.\n' +
      '\n' +
      'The loop ends by itself, with one line, when all jobs ended or are lost, when the app that started it is\n' +
      `gone, and after ${NO_WORK_MINUTES.default} minutes without a sign of work, so that a stopped agent does not look alive. Signs of\n` +
      'work: the progress file changed; another growcodes command worked on one of the jobs or in the project on\n' +
      'this computer; Grow saw a tool call for a job (also over MCP) or a life signal of its sub-tasks; a job\n' +
      'waits for an answer of the project owner. It keeps trying while Grow restarts or the network is away.\n' +
      '\n' +
      'The progress file is JSON as in the MCP tool grow_heartbeat_node: {message, unitKey, items: [{key, state,\n' +
      'detail}], done, total, unit, stage, agents}. Item states: pending, running, done, failed, skipped, blocked.\n' +
      'For several jobs or units write a list of reports, each with its "leaseId". The loop sends the file when it\n' +
      'changed.\n' +
      '\n' +
      'Exit code 1: a job was lost, or there was no sign of work.',
    flags: {
      loop: {
        type: 'boolean',
        description: 'Keep the leases alive until they end',
      },
      'progress-file': {
        type: 'string',
        description: 'Progress for the User Panel as JSON (- = stdin)',
      },
      message: {
        type: 'string',
        description: 'What you do now, in plain words (without --loop)',
      },
      interval: {
        type: 'number',
        description:
          'With --loop: seconds between signals (default: as the claim said)',
      },
      'no-work-minutes': {
        type: 'number',
        description: `With --loop: end after this long without work (default ${NO_WORK_MINUTES.default})`,
      },
    },
    async run(ctx) {
      requireArg(ctx, 0, 'leaseId');
      const leaseIds = [...new Set(ctx.args.positionals)];
      if (flagBool(ctx.args.flags, 'loop')) return signalLoop(ctx, leaseIds);
      for (const name of ['interval', 'no-work-minutes'])
        if (ctx.args.flags[name] !== undefined)
          throw usageError(`--${name} works only with --loop`);
      return signalOnce(ctx, leaseIds);
    },
  },
  {
    path: ['workflow', 'held'],
    summary: 'List the jobs this connection holds now, in all projects',
    usage: 'workflow held [--project <id>]',
    details:
      'For a new chat that goes on with the jobs of an earlier one: do not claim or release them. Shows the\n' +
      'project, step, sub-tasks, last life signal and the time left. A job without life signals is given back\n' +
      'earlier than that (after 10 minutes, unless the project says otherwise).',
    async run(ctx) {
      const api = ctx.api();
      const caller = await api.request<Caller>('GET', 'harness/whoami');
      const only = flagString(ctx.args.flags, 'project');
      if (only !== undefined) await ctx.projectId();
      const listed = await api.request<unknown>('GET', 'projects');
      const all = (Array.isArray(listed) ? listed : []) as Array<{
        id: string;
        name?: string | null;
      }>;
      const projects =
        only === undefined
          ? all
          : [all.find((project) => project.id === only) ?? { id: only }];
      const found = new Map<string, HeldJob[]>();
      const failures: unknown[] = [];
      const queue = [...projects];
      await Promise.all(
        Array.from({ length: HELD_CONCURRENCY }, async () => {
          for (let next = queue.shift(); next; next = queue.shift())
            try {
              found.set(
                next.id,
                await heldInProject(
                  ctx,
                  { id: next.id, name: next.name ?? null },
                  caller,
                ),
              );
            } catch (error) {
              if (
                error instanceof CliError &&
                error.exitCode !== EXIT_CODES.remote
              )
                throw error;
              failures.push(error);
              ctx.out.info(
                `Cannot read project ${next.name ?? next.id}: ${errorFacts(error).message}`,
              );
            }
        }),
      );
      if (projects.length && failures.length === projects.length)
        throw failures[0];
      const jobs = projects.flatMap((project) => found.get(project.id) ?? []);
      ctx.out.result(
        {
          jobs,
          ...(failures.length ? { unreadProjects: failures.length } : {}),
        },
        () => renderHeld(jobs, ctx.rt.now()),
      );
    },
  },
];
