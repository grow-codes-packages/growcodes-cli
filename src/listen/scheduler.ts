/**
 * The `growcodes listen` scheduler: learns about claimable leases from the
 * event stream (or the long-poll fallback), claims up to the free slots in one
 * batch, starts one local agent per lease, keeps every running lease alive with
 * one batch heartbeat, stops agents whose lease was lost, and fails leases
 * whose agent exited without submitting.
 */
import fs from 'node:fs';
import path from 'node:path';
import { CliError, errorFacts } from '../errors.js';
import type { RequestOptions } from '../http.js';
import { redactSecrets } from '../redact.js';
import {
  HARNESS_MAX_PARALLEL_LEASES,
  type HarnessClaimBatchRequest,
  type HarnessClaimBatchResult,
  type HarnessClaimResult,
  type HarnessEventSnapshot,
  type HarnessHeartbeatBatchResult,
  type HarnessNodeInstructions,
  type HarnessNodeLease,
  type HarnessStreamLeaseEvent,
  type HarnessStreamRunEvent,
  type HarnessSubmitResult,
  type HarnessWaitForWorkResult,
} from '../wire-types.js';
import {
  buildAgentPlan,
  extractFinalMessage,
  writeJobFiles,
  type AgentProcess,
  type AgentSpawner,
  type ListenAgent,
  type McpLaunch,
} from './agents.js';
import { ConnectionMonitor, isOutage, reconnectDelay } from './connection.js';
import type { EffortLevel } from './effort.js';
import type { HarnessStreamHandlers } from './sse.js';

/** Longest fail reason the Platform accepts is 2,000 characters; stay below. */
export const FAIL_REASON_MAX_CHARS = 1900;

/** Minimal API surface the scheduler uses (the CLI's ApiClient). */
export interface ListenApi {
  request<T = unknown>(
    method: string,
    path: string,
    options?: RequestOptions,
  ): Promise<T>;
}

/** Something that delivers lease events until aborted. */
export interface LeaseEventSource {
  run(
    handlers: HarnessStreamHandlers,
    signal: AbortSignal,
  ): Promise<'aborted' | 'unsupported'>;
}

/** What the listener reports (status line, log lines or JSON lines). */
export interface ListenReporter {
  /**
   * One event.
   *
   * @param name - Event name (`claimed`, `started`, `accepted`, …).
   * @param data - Details.
   */
  event(name: string, data: Record<string, unknown>): void;
  /**
   * Current state for a live status line.
   *
   * @param state - Counters.
   */
  status(state: ListenerState): void;
}

/** Counters shown in the status line. */
export interface ListenerState {
  mode: 'connecting' | 'stream' | 'poll' | 'stopping';
  busy: number;
  capacity: number;
  waiting: number;
  accepted: number;
  failed: number;
  lost: number;
}

/** Options of {@link Listener}. */
export interface ListenerOptions {
  api: ListenApi;
  events: LeaseEventSource | null;
  /** Shared with the event stream: whether Grow can be reached. */
  monitor?: ConnectionMonitor;
  spawner: AgentSpawner;
  /** Projects to work on; null = every project the login may use. */
  projectIds: string[] | null;
  /** Lists project ids for the long-poll fallback without a project list. */
  listProjects(): Promise<string[]>;
  concurrency: number;
  agent: ListenAgent;
  exec?: string;
  model?: string;
  /** Replaces the default permission arguments of codex/claude. */
  agentArgs?: string[];
  /** Effort levels codex/claude support here (default: all; empty: pass none). */
  effortLevels?: readonly EffortLevel[];
  workdir: string;
  /** Stop after the first batch of leases finished. */
  once: boolean;
  mcp: McpLaunch;
  /** Environment for the child agents (GROW_* variables are added). */
  childEnv: Record<string, string>;
  apiUrl: string;
  mcpUrl: string;
  reporter: ListenReporter;
  /** Session heartbeat (`transport: cli`, capacity, busy). */
  sessionHeartbeat(busy: number): Promise<void>;
  /** Timings (tests shorten them). */
  timing?: Partial<ListenerTiming>;
  /** Abortable real-time sleep. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  /** Keep the job directory of accepted leases (default: removed). */
  keepJobFiles?: boolean;
  /** Removes a directory (injectable). */
  removeDir?(dir: string): Promise<void>;
}

/** Timings of the listener (milliseconds). */
export interface ListenerTiming {
  /** How often the heartbeat timer checks (default 1 s). */
  tickMs: number;
  /** Lease heartbeat interval when the claim did not say (default 60 s). */
  heartbeatMs: number;
  /** Session heartbeat interval (default 30 s). */
  sessionHeartbeatMs: number;
  /** Debounce before claiming after events (default 25 ms). */
  claimDebounceMs: number;
  /** Retry delay after a failed claim (default 5 s). */
  claimRetryMs: number;
  /** Grace between SIGTERM and SIGKILL (default 10 s). */
  killGraceMs: number;
  /** Long-poll seconds per wait in fallback mode (default 50). */
  pollSeconds: number;
  /** Fallback waits before trying the stream again (default 10). */
  pollRounds: number;
}

const DEFAULT_TIMING: ListenerTiming = {
  tickMs: 1000,
  heartbeatMs: 60_000,
  sessionHeartbeatMs: 30_000,
  claimDebounceMs: 25,
  claimRetryMs: 5000,
  killGraceMs: 10_000,
  pollSeconds: 50,
  pollRounds: 10,
};

/** A lease known to be claimable. */
interface PendingLease {
  projectId: string;
  createdAt: number;
  /** Swarm sub-task (has a parent lease). */
  subtask: boolean;
}

/**
 * Slots parent and regular leases may use. The rest stay free for swarm
 * sub-tasks, so parents that wait on their own sub-tasks cannot take every
 * slot (deadlock). With one slot, that slot takes either kind.
 *
 * @param concurrency - Total slots.
 */
export function regularSlotCap(concurrency: number): number {
  if (concurrency <= 1) return 1;
  return Math.max(1, concurrency - Math.ceil(concurrency / 4));
}

/** How a job ended. */
export type JobOutcome = 'accepted' | 'failed' | 'lost' | 'released';

/** One claimed lease and its agent. */
interface Job {
  lease: HarnessNodeLease;
  projectId: string;
  heartbeatMs: number;
  state: 'starting' | 'running';
  proc: AgentProcess | null;
  /** Set when the lease closed or was lost while the agent ran. */
  closed: 'accepted' | 'lost' | null;
  /** The user stopped the listener hard (second Ctrl+C). */
  killedByUser: boolean;
  dir: string | null;
}

/** Summary returned by {@link Listener.run}. */
export interface ListenSummary {
  accepted: number;
  failed: number;
  lost: number;
  released: number;
  claimed: number;
}

/**
 * Lease path helper.
 *
 * @param projectId - Project.
 * @param leaf - Path after `harness/nodes`.
 */
function nodesPath(projectId: string, leaf = ''): string {
  return `projects/${encodeURIComponent(projectId)}/harness/nodes${leaf ? `/${leaf}` : ''}`;
}

/** The listener. */
export class Listener {
  private readonly timing: ListenerTiming;
  private readonly monitor: ConnectionMonitor;
  private readonly pending = new Map<string, PendingLease>();
  private readonly jobs = new Map<string, Job>();
  private readonly summary: ListenSummary = {
    accepted: 0,
    failed: 0,
    lost: 0,
    released: 0,
    claimed: 0,
  };
  private mode: ListenerState['mode'] = 'connecting';
  /** `listening` was reported for the current event stream. */
  private announced = false;
  private stopping = false;
  private hardStopped = false;
  private claimingDone = false;
  private claiming: Promise<void> | null = null;
  private claimTimer: ReturnType<typeof setTimeout> | null = null;
  private nextHeartbeatAt = Infinity;
  private readonly lifetime = new AbortController();
  private streamAbort = new AbortController();
  private finished!: () => void;
  private readonly done = new Promise<void>((r) => (this.finished = r));

  /**
   * @param options - Dependencies and settings.
   */
  constructor(private readonly options: ListenerOptions) {
    this.timing = { ...DEFAULT_TIMING, ...(options.timing ?? {}) };
    this.monitor = options.monitor ?? new ConnectionMonitor();
    if (
      !Number.isInteger(options.concurrency) ||
      options.concurrency < 1 ||
      options.concurrency > HARNESS_MAX_PARALLEL_LEASES
    )
      throw new Error(`concurrency must be 1-${HARNESS_MAX_PARALLEL_LEASES}`);
  }

  /** Free agent slots. */
  free(): number {
    if (this.stopping || this.claimingDone) return 0;
    return Math.max(0, this.options.concurrency - this.jobs.size);
  }

  /** Current counters. */
  state(): ListenerState {
    return {
      mode: this.stopping
        ? 'stopping'
        : this.monitor.lost
          ? 'connecting'
          : this.mode,
      busy: this.jobs.size,
      capacity: this.options.concurrency,
      waiting: this.pending.size,
      accepted: this.summary.accepted,
      failed: this.summary.failed,
      lost: this.summary.lost,
    };
  }

  /** Reports the status line. */
  private status(): void {
    this.options.reporter.status(this.state());
  }

  /**
   * Runs until stopped (or, with `once`, until the first batch finished).
   */
  async run(): Promise<ListenSummary> {
    const tick = setInterval(() => void this.tick(), this.timing.tickMs);
    const session = setInterval(
      () => void this.sessionHeartbeat(),
      this.timing.sessionHeartbeatMs,
    );
    void this.sessionHeartbeat();
    this.status();
    const receive = this.receive().catch((error: unknown) => this.end(error));
    try {
      await this.done;
      await receive;
    } finally {
      clearInterval(tick);
      clearInterval(session);
      if (this.claimTimer) clearTimeout(this.claimTimer);
      this.lifetime.abort();
    }
    if (this.fatal) throw this.fatal;
    return { ...this.summary };
  }

  private fatal: unknown = null;

  /**
   * Grow refused this listener (signed out, no rights): stop with the error.
   *
   * @param error - Refusal.
   */
  private end(error: unknown): void {
    if (this.fatal) return;
    this.fatal = error;
    this.options.reporter.event('error', {
      ...errorFacts(error),
      ...(error instanceof CliError ? { code: error.code } : {}),
    });
    if (!this.stopping) this.stop();
  }

  /**
   * Stops the listener. First call: stop claiming, release leases whose agent
   * has not started, let running agents finish. Second call: stop the agents
   * too and release their leases.
   */
  stop(): void {
    if (this.stopping) {
      if (this.hardStopped) return;
      this.hardStopped = true;
      this.options.reporter.event('stopping', { force: true });
      for (const job of this.jobs.values()) {
        job.killedByUser = true;
        job.proc?.kill(this.timing.killGraceMs);
      }
      return;
    }
    this.stopping = true;
    this.streamAbort.abort();
    this.lifetime.abort();
    this.options.reporter.event('stopping', {
      running: this.jobs.size,
    });
    this.status();
    this.checkDone();
  }

  /** Resolves `run()` once nothing runs any more. */
  private checkDone(): void {
    if ((this.stopping || this.claimingDone) && this.jobs.size === 0) {
      this.stopping = true;
      this.streamAbort.abort();
      this.lifetime.abort();
      this.finished();
    }
  }

  /** Receives work: event stream first, long-poll when it is unavailable. */
  private async receive(): Promise<void> {
    while (!this.stopping) {
      if (this.options.events) {
        this.mode = 'connecting';
        this.status();
        this.streamAbort = new AbortController();
        const end = await this.options.events.run(
          this.handlers(),
          this.streamAbort.signal,
        );
        if (end === 'aborted' || this.stopping) return;
        this.announced = false;
        this.options.reporter.event('fallback', {
          reason: 'event stream not available; long-polling instead',
        });
      }
      this.mode = 'poll';
      this.status();
      await this.poll(this.options.events ? this.timing.pollRounds : Infinity);
    }
  }

  /** Stream handlers. */
  handlers(): HarnessStreamHandlers {
    return {
      onReady: () => {
        this.mode = 'stream';
        // Not again after every new connection of the stream.
        if (!this.announced)
          this.options.reporter.event('listening', {
            transport: 'stream',
            projectIds: this.options.projectIds,
          });
        this.announced = true;
        this.status();
      },
      onSnapshot: (snapshot) => this.onSnapshot(snapshot),
      onLease: (event) => this.onLease(event),
      onRun: (event) => this.onRun(event),
    };
  }

  /**
   * Replaces what is known to be claimable with a snapshot.
   *
   * @param snapshot - Snapshot.
   */
  onSnapshot(snapshot: HarnessEventSnapshot): void {
    this.mode = this.mode === 'connecting' ? 'stream' : this.mode;
    this.pending.clear();
    for (const lease of snapshot.leases ?? []) this.learn(lease);
    this.status();
    this.scheduleClaim();
  }

  /**
   * Remembers a claimable lease.
   *
   * @param lease - Lease.
   */
  private learn(
    lease: Pick<
      HarnessNodeLease,
      'leaseId' | 'projectId' | 'status' | 'createdAt' | 'parentLeaseId'
    >,
  ): void {
    if (lease.status !== 'claimable' || this.jobs.has(lease.leaseId)) return;
    if (
      this.options.projectIds &&
      !this.options.projectIds.includes(lease.projectId)
    )
      return;
    this.pending.set(lease.leaseId, {
      projectId: lease.projectId,
      createdAt: Date.parse(lease.createdAt) || Date.now(),
      subtask: Boolean(lease.parentLeaseId),
    });
  }

  /**
   * Applies one lease change.
   *
   * @param event - Lease event.
   */
  onLease(event: HarnessStreamLeaseEvent): void {
    const lease = event.lease;
    if (!lease?.leaseId) return;
    if (event.type === 'lease.claimable') {
      this.learn({
        leaseId: lease.leaseId,
        projectId: event.projectId,
        status: 'claimable',
        createdAt: lease.createdAt,
        parentLeaseId: lease.parentLeaseId ?? null,
      });
      this.scheduleClaim();
    } else {
      this.pending.delete(lease.leaseId);
      const job = this.jobs.get(lease.leaseId);
      if (job && event.type === 'lease.closed')
        this.closeJob(job, lease.status === 'accepted' ? 'accepted' : 'lost');
    }
    this.status();
  }

  /**
   * A run stopped: stop its agents.
   *
   * @param event - Run event.
   */
  onRun(event: HarnessStreamRunEvent): void {
    if (event.type !== 'run.stopped') return;
    for (const job of this.jobs.values()) {
      if (job.lease.workflowExecutionId === event.executionId)
        this.closeJob(job, 'lost');
    }
  }

  /**
   * Marks a job's lease as closed; a lost lease stops its agent.
   *
   * @param job - Job.
   * @param how - Accepted (the agent submitted) or lost.
   */
  private closeJob(job: Job, how: 'accepted' | 'lost'): void {
    if (job.closed) return;
    job.closed = how;
    if (how === 'lost') {
      this.options.reporter.event('lost', {
        leaseId: job.lease.leaseId,
        projectId: job.projectId,
      });
      job.proc?.kill(this.timing.killGraceMs);
    }
  }

  /** Claims soon (coalesces bursts of events). */
  scheduleClaim(): void {
    if (this.claimTimer || this.claimablePicks() === 0) return;
    this.claimTimer = setTimeout(() => {
      this.claimTimer = null;
      this.claimNow().catch((error: unknown) => this.end(error));
    }, this.timing.claimDebounceMs);
  }

  /** Claims until the slots are full or nothing is known to be claimable. */
  claimNow(): Promise<void> {
    this.claiming ??= this.claimLoop().finally(() => {
      this.claiming = null;
    });
    return this.claiming;
  }

  /** Running jobs that are not swarm sub-tasks. */
  private runningRegular(): number {
    return [...this.jobs.values()].filter((j) => !j.lease.parentLeaseId).length;
  }

  /** Slots a regular (non sub-task) lease may still take. */
  private freeRegular(): number {
    return Math.min(
      this.free(),
      Math.max(
        0,
        regularSlotCap(this.options.concurrency) - this.runningRegular(),
      ),
    );
  }

  /** How many known claimable leases could be claimed now. */
  private claimablePicks(): number {
    if (this.free() === 0) return 0;
    let subtasks = 0;
    let regular = 0;
    for (const p of this.pending.values())
      if (p.subtask) subtasks += 1;
      else regular += 1;
    return (
      Math.min(subtasks, this.free()) + Math.min(regular, this.freeRegular())
    );
  }

  /**
   * Known claimable leases of one kind, oldest first.
   *
   * @param subtask - Sub-tasks or regular leases.
   */
  private pendingOf(subtask: boolean): Array<[string, PendingLease]> {
    return [...this.pending.entries()]
      .filter(([, p]) => p.subtask === subtask)
      .sort((a, b) => a[1].createdAt - b[1].createdAt);
  }

  /**
   * Claim loop body: swarm sub-tasks first (by lease id, any free slot), then
   * regular leases up to the regular-slot cap.
   */
  private async claimLoop(): Promise<void> {
    let failures = 0;
    while (this.claimablePicks() > 0) {
      const subtasks = this.pendingOf(true);
      let projectId: string;
      let body: HarnessClaimBatchRequest;
      let subtaskClaim: boolean;
      if (subtasks.length > 0 && this.free() > 0) {
        projectId = subtasks[0][1].projectId;
        const ids = subtasks
          .filter(([, p]) => p.projectId === projectId)
          .slice(0, Math.min(this.free(), HARNESS_MAX_PARALLEL_LEASES))
          .map(([id]) => id);
        body = { max: ids.length, leaseIds: ids };
        subtaskClaim = true;
      } else {
        const regular = this.pendingOf(false);
        projectId = regular[0][1].projectId;
        const known = regular.filter(
          ([, p]) => p.projectId === projectId,
        ).length;
        body = {
          max: Math.min(this.freeRegular(), known, HARNESS_MAX_PARALLEL_LEASES),
          includeSubtasks: false,
        };
        subtaskClaim = false;
      }
      let result: HarnessClaimBatchResult;
      try {
        result = await this.options.api.request<HarnessClaimBatchResult>(
          'POST',
          nodesPath(projectId, 'claim-batch'),
          { body },
        );
      } catch (error) {
        // One line per series of failures, none when the user already knows.
        if (failures === 0 && !this.monitor.lost)
          this.options.reporter.event('claim_failed', {
            projectId,
            ...errorFacts(error),
          });
        if (error instanceof CliError && [401, 403].includes(error.status ?? 0))
          throw error;
        await this.options.sleep(
          Math.max(
            this.timing.claimRetryMs,
            reconnectDelay(failures, Math.random, error),
          ),
          this.lifetime.signal,
        );
        failures += 1;
        continue;
      }
      failures = 0;
      const claimed = result?.claimed ?? [];
      for (const claim of claimed) this.pending.delete(claim.lease.leaseId);
      if (subtaskClaim) {
        // Requested sub-tasks that were not claimed are gone (taken or closed).
        for (const id of body.leaseIds ?? []) this.pending.delete(id);
      } else if (claimed.length < body.max || !result?.remaining) {
        // Whatever we thought was claimable in this project is gone.
        for (const [id, p] of this.pending)
          if (p.projectId === projectId && !p.subtask) this.pending.delete(id);
      }
      // Never run more than the slots we asked for: a server that returns
      // extra leases gets them back at once so another worker can take them.
      const room = subtaskClaim ? this.free() : this.freeRegular();
      const accepted = claimed.slice(0, Math.max(0, Math.min(body.max, room)));
      for (const extra of claimed.slice(accepted.length)) {
        this.options.reporter.event('released_extra', {
          leaseId: extra.lease.leaseId,
          projectId,
        });
        void this.options.api
          .request(
            'POST',
            nodesPath(
              projectId,
              `${encodeURIComponent(extra.lease.leaseId)}/release`,
            ),
            { body: {} },
          )
          .catch(() => undefined);
      }
      for (const claim of accepted) this.startJob(projectId, claim);
      if (claimed.length > 0 && this.options.once) this.claimingDone = true;
      this.status();
      if (claimed.length === 0 && !subtaskClaim) break;
    }
  }

  /**
   * Starts the agent of a claimed lease.
   *
   * @param projectId - Project.
   * @param claim - Claim result.
   */
  private startJob(projectId: string, claim: HarnessClaimResult): void {
    const lease = {
      ...claim.lease,
      projectId: claim.lease.projectId ?? projectId,
    };
    const heartbeatMs = Math.max(
      5000,
      Math.min(
        this.timing.heartbeatMs,
        (claim.heartbeatIntervalSeconds || 60) * 1000,
      ),
    );
    const job: Job = {
      lease,
      projectId: lease.projectId,
      heartbeatMs,
      state: 'starting',
      proc: null,
      closed: null,
      killedByUser: false,
      dir: null,
    };
    this.jobs.set(lease.leaseId, job);
    this.summary.claimed += 1;
    this.nextHeartbeatAt = Math.min(
      this.nextHeartbeatAt,
      Date.now() + heartbeatMs,
    );
    this.options.reporter.event('claimed', {
      leaseId: lease.leaseId,
      projectId: lease.projectId,
      workflow: lease.workflowName,
      node: lease.nodeLabel,
      runtime: lease.runtime ?? null,
    });
    void this.launch(job);
  }

  /**
   * Writes the job files and starts the agent.
   *
   * @param job - Job.
   */
  private async launch(job: Job): Promise<void> {
    const { lease } = job;
    let outcome: JobOutcome;
    try {
      const instructions = await this.options.api
        .request<HarnessNodeInstructions>(
          'GET',
          nodesPath(
            job.projectId,
            `${encodeURIComponent(lease.leaseId)}/instructions`,
          ),
        )
        .catch(() => null);
      const files = await writeJobFiles(
        this.options.workdir,
        lease,
        instructions,
        this.options.mcp,
      );
      job.dir = files.dir;
      if (this.stopping || job.closed) {
        outcome =
          job.closed === 'accepted' ? 'accepted' : await this.release(job);
        return this.finishJob(job, outcome);
      }
      const plan = buildAgentPlan(this.options.agent, {
        dir: files.dir,
        prompt: files.prompt,
        mcp: this.options.mcp,
        mcpConfigFile: files.mcpConfigFile,
        exec: this.options.exec,
        model: this.options.model,
        agentArgs: this.options.agentArgs,
        requestedEffort: instructions?.requestedEffort,
        effortLevels: this.options.effortLevels,
        env: {
          ...this.options.childEnv,
          ...(this.options.mcp.env ?? {}),
          GROW_LEASE_ID: lease.leaseId,
          GROW_PROJECT_ID: job.projectId,
          GROW_API_URL: this.options.apiUrl,
          GROW_MCP_URL: this.options.mcpUrl,
        },
      });
      job.proc = this.options.spawner.spawn(plan, files.logFile);
      job.state = 'running';
      this.options.reporter.event('started', {
        leaseId: lease.leaseId,
        agent: this.options.agent,
        pid: job.proc.pid ?? null,
        dir: files.dir,
        effort: plan.effort,
        requestedEffort: plan.requestedEffort,
      });
      this.status();
      const exit = await job.proc.exited;
      outcome = await this.afterExit(job, exit);
    } catch (error) {
      this.options.reporter.event('error', {
        leaseId: lease.leaseId,
        ...errorFacts(error),
      });
      outcome = job.killedByUser
        ? await this.release(job)
        : await this.fail(
            job,
            `growcodes listen could not start the local agent: ${(error as Error)?.message ?? error}`,
          );
    }
    this.finishJob(job, outcome);
  }

  /**
   * Decides what an agent's exit means for its lease.
   *
   * @param job - Job.
   * @param exit - Exit code and spawn error.
   */
  private async afterExit(
    job: Job,
    exit: { code: number | null; error?: string },
  ): Promise<JobOutcome> {
    if (job.closed === 'accepted') return 'accepted';
    if (job.closed === 'lost') return 'lost';
    // Ask the Platform: a batch heartbeat of this one lease says whether it is
    // still ours (agent stopped without submitting) or closed (submitted).
    let state: HarnessHeartbeatBatchResult | null = null;
    for (let attempt = 0; attempt < 2 && !state; attempt++) {
      if (attempt > 0)
        await this.options.sleep(2000, new AbortController().signal);
      try {
        state = await this.options.api.request<HarnessHeartbeatBatchResult>(
          'POST',
          nodesPath(job.projectId, 'heartbeat-batch'),
          { body: { leaseIds: [job.lease.leaseId] } },
        );
      } catch {
        state = null;
      }
    }
    if (!state) {
      // Unknown: never fail a lease the agent may have submitted. The lease
      // expires on its own if it is still open.
      this.options.reporter.event('error', {
        leaseId: job.lease.leaseId,
        message: 'Could not check the lease after its agent exited',
      });
      return 'lost';
    }
    const lost = state.lost?.find((l) => l.leaseId === job.lease.leaseId);
    if (lost) return lost.status === 'accepted' ? 'accepted' : 'lost';
    if (job.killedByUser) return this.release(job);
    // The agent finished cleanly and printed an answer but never submitted
    // it (for example its Grow tools were unavailable): submit that answer
    // for it. The server validates it exactly like a submit from the agent.
    if (exit.code === 0 && !exit.error) {
      const fallback = await this.submitFinalMessage(job);
      if (fallback) return fallback;
    }
    const why = exit.error
      ? `could not start (${exit.error})`
      : `exited with code ${exit.code ?? 'null'}`;
    const tail = job.proc?.stderrTail().trim();
    return this.fail(
      job,
      `Local ${this.options.agent} agent ${why} without submitting the output.${tail ? ` stderr: ${tail}` : ''}`,
    );
  }

  /**
   * Submits the agent's final message when it ended without submitting.
   *
   * @param job - Job whose agent exited with code 0.
   * @returns `accepted`, `failed` (rejected output) or null (no answer found).
   */
  private async submitFinalMessage(job: Job): Promise<JobOutcome | null> {
    if (!job.dir || this.options.agent === 'custom') return null;
    let log: string;
    try {
      log = await fs.promises.readFile(path.join(job.dir, 'agent.log'), 'utf8');
    } catch {
      return null;
    }
    const text = extractFinalMessage(log);
    if (!text) return null;
    let output: unknown = text;
    const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(text);
    const candidate = fenced ? fenced[1] : text;
    try {
      output = JSON.parse(candidate);
    } catch {
      output = text;
    }
    try {
      const result = await this.options.api.request<HarnessSubmitResult>(
        'POST',
        nodesPath(
          job.projectId,
          `${encodeURIComponent(job.lease.leaseId)}/submit`,
        ),
        { body: { output } },
      );
      this.options.reporter.event('submitted_final_message', {
        leaseId: job.lease.leaseId,
        accepted: result?.accepted !== false,
      });
      if (result?.accepted === false)
        return this.fail(
          job,
          `Local ${this.options.agent} agent did not submit; its final answer was rejected: ${JSON.stringify(result.errors ?? []).slice(0, 1500)}`,
        );
      return 'accepted';
    } catch (error) {
      this.options.reporter.event('error', {
        leaseId: job.lease.leaseId,
        ...errorFacts(error),
      });
      return null;
    }
  }

  /**
   * Releases a lease (best effort).
   *
   * @param job - Job.
   */
  private async release(job: Job): Promise<JobOutcome> {
    await this.options.api
      .request(
        'POST',
        nodesPath(
          job.projectId,
          `${encodeURIComponent(job.lease.leaseId)}/release`,
        ),
        { body: {} },
      )
      .catch(() => undefined);
    return 'released';
  }

  /**
   * Fails a lease with a redacted reason (best effort).
   *
   * @param job - Job.
   * @param reason - Why.
   */
  private async fail(job: Job, reason: string): Promise<JobOutcome> {
    const text = redactSecrets(reason).slice(0, FAIL_REASON_MAX_CHARS);
    await this.options.api
      .request(
        'POST',
        nodesPath(
          job.projectId,
          `${encodeURIComponent(job.lease.leaseId)}/fail`,
        ),
        { body: { reason: text } },
      )
      .catch(() => undefined);
    return 'failed';
  }

  /**
   * Frees the slot of a finished job.
   *
   * @param job - Job.
   * @param outcome - How it ended.
   */
  private finishJob(job: Job, outcome: JobOutcome): void {
    if (!this.jobs.has(job.lease.leaseId)) return;
    this.jobs.delete(job.lease.leaseId);
    this.summary[outcome] += 1;
    this.options.reporter.event(outcome, {
      leaseId: job.lease.leaseId,
      projectId: job.projectId,
      ...(job.dir && outcome !== 'accepted' ? { dir: job.dir } : {}),
    });
    if (
      outcome === 'accepted' &&
      job.dir &&
      !this.options.keepJobFiles &&
      this.options.removeDir
    )
      void this.options.removeDir(job.dir).catch(() => undefined);
    this.status();
    void this.sessionHeartbeat();
    this.checkDone();
    this.scheduleClaim();
  }

  /** Heartbeat timer: one batch heartbeat per project for running leases. */
  async tick(): Promise<void> {
    if (this.jobs.size === 0 || Date.now() < this.nextHeartbeatAt) return;
    const jobs = [...this.jobs.values()].filter((j) => !j.closed);
    const interval = Math.min(
      this.timing.heartbeatMs,
      ...jobs.map((j) => j.heartbeatMs),
    );
    this.nextHeartbeatAt = Date.now() + interval;
    await this.heartbeatAll(jobs);
  }

  /**
   * Sends batch heartbeats and stops agents of lost leases.
   *
   * @param jobs - Jobs to keep alive.
   */
  async heartbeatAll(jobs: Job[] = [...this.jobs.values()]): Promise<void> {
    const byProject = new Map<string, Job[]>();
    for (const job of jobs) {
      if (job.closed) continue;
      byProject.set(job.projectId, [
        ...(byProject.get(job.projectId) ?? []),
        job,
      ]);
    }
    for (const [projectId, list] of byProject) {
      for (let i = 0; i < list.length; i += HARNESS_MAX_PARALLEL_LEASES) {
        const chunk = list.slice(i, i + HARNESS_MAX_PARALLEL_LEASES);
        let result: HarnessHeartbeatBatchResult;
        try {
          result = await this.options.api.request<HarnessHeartbeatBatchResult>(
            'POST',
            nodesPath(projectId, 'heartbeat-batch'),
            { body: { leaseIds: chunk.map((j) => j.lease.leaseId) } },
          );
        } catch (error) {
          if (!this.monitor.lost)
            this.options.reporter.event('heartbeat_failed', {
              projectId,
              ...errorFacts(error),
            });
          continue;
        }
        for (const lost of result?.lost ?? []) {
          const job = this.jobs.get(lost.leaseId);
          if (job)
            this.closeJob(
              job,
              lost.status === 'accepted' ? 'accepted' : 'lost',
            );
        }
      }
    }
  }

  /** Session heartbeat with capacity and busy slots (best effort). */
  private async sessionHeartbeat(): Promise<void> {
    await this.options.sessionHeartbeat(this.jobs.size).catch(() => undefined);
  }

  /**
   * Long-poll fallback: `nodes/wait` per project.
   *
   * @param rounds - Waits before returning (Infinity = until stopped).
   */
  private async poll(rounds: number): Promise<void> {
    let projects = this.options.projectIds;
    /** Failed requests in a row. */
    let failures = 0;
    /** Pauses after a passing failure; a refusal ends the listener. */
    const failed = async (error: unknown, projectId?: string) => {
      if (this.stopping) return;
      if (isOutage(error)) this.monitor.failed(error);
      else if (
        error instanceof CliError &&
        // With --all one project may be gone; the others go on.
        (this.options.projectIds || error.status !== 404)
      )
        throw error;
      else if (failures === 0)
        this.options.reporter.event('error', {
          ...(projectId ? { projectId } : {}),
          ...errorFacts(error),
        });
      await this.options.sleep(
        Math.max(2000, reconnectDelay(failures, Math.random, error)),
        this.lifetime.signal,
      );
      failures += 1;
    };
    /** Grow answered. */
    const answered = (): void => {
      failures = 0;
      this.monitor.answered();
    };
    for (let round = 0; round < rounds && !this.stopping; round++) {
      if (this.free() === 0) {
        await this.options.sleep(2000, this.lifetime.signal);
        continue;
      }
      if (!projects) {
        try {
          projects = await this.options.listProjects();
          answered();
        } catch (error) {
          await failed(error);
          continue;
        }
        if (projects.length === 0) {
          await this.options.sleep(30_000, this.lifetime.signal);
          projects = null;
          continue;
        }
      }
      const seconds = Math.max(
        1,
        Math.floor(this.timing.pollSeconds / projects.length),
      );
      for (const projectId of projects) {
        if (this.stopping || this.free() === 0) break;
        const started = Date.now();
        try {
          const result =
            await this.options.api.request<HarnessWaitForWorkResult>(
              'GET',
              nodesPath(projectId, 'wait'),
              {
                query: { timeoutSeconds: seconds },
                timeoutMs: (seconds + 30) * 1000,
                signal: this.lifetime.signal,
              },
            );
          answered();
          for (const lease of result?.leases ?? [])
            this.learn({ ...lease, projectId: lease.projectId ?? projectId });
          if (this.pending.size) await this.claimNow();
        } catch (error) {
          await failed(error, projectId);
          continue;
        }
        // Never spin when the server answers early with nothing.
        const elapsed = Date.now() - started;
        if (elapsed < 2000 && this.pending.size === 0)
          await this.options.sleep(2000 - elapsed, this.lifetime.signal);
      }
      if (!this.options.projectIds) projects = null;
    }
  }
}

/**
 * Default work directory of the listener.
 *
 * @param configDir - CLI config directory.
 */
export function defaultWorkdir(configDir: string): string {
  return path.join(configDir, 'listen');
}
