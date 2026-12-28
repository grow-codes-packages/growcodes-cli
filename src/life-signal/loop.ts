/**
 * `growcodes workflow heartbeat <leaseId>... --loop` (GRO-3415): one silent
 * process that keeps claimed jobs alive, so that an AI app needs no timer of
 * its own for every life signal.
 *
 * It ends by itself when
 * - every job ended or is lost,
 * - there was no sign of real work for a fixed time. Signs are: the progress
 *   file changed; another `growcodes` command worked on one of the jobs or the
 *   project on this computer; Grow saw work on a job (a tool call, also over
 *   MCP, or the life signal of a helper's sub-task); a job waits for an answer
 *   of the project owner,
 * - the app that started it is gone,
 * - a newer loop took over all its jobs,
 * - Grow refuses it (signed out, no rights).
 *
 * While Grow cannot be reached it keeps trying, and that time does not count
 * as time without work. The same holds for a computer that slept.
 */
import { randomUUID } from 'node:crypto';
import { CliError, EXIT_CODES, errorFacts } from '../errors.js';
import type { ApiClient } from '../http.js';
import { isOutage, reconnectDelay } from '../listen/connection.js';
import type {
  HarnessHeartbeatBatchResult,
  HarnessLeaseStatus,
  HarnessNodeLease,
} from '../wire-types.js';
import type { LeaseNotes } from './notes.js';
import type { JobProgress } from './progress.js';

/** Pause between two looks at the progress file, the app and the clock. */
export const TICK_MS = 2_000;

/** How often the loop looks whether a newer one took over. */
const OWNER_CHECK_MS = 10_000;

/** A longer gap between two looks means that the computer slept. */
const SLEPT_MS = 90_000;

/** Grow shows a named sub-agent as working for 10 minutes after a report. */
const AGENTS_REPEAT_MS = 5 * 60_000;

/** Longest wait for one answer. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Most pages of claimed jobs read to find the jobs of the loop. */
const PAGES_MAX = 5;

/** Why a loop ended. */
export type LoopEndReason =
  'ended' | 'no_work' | 'app_gone' | 'replaced' | 'interrupted';

/** A job that is no longer held. */
export type EndedJob = HarnessHeartbeatBatchResult['lost'][number];

/** Result of {@link LifeSignalLoop.run}. */
export interface LoopEnd {
  reason: LoopEndReason;
  /** Jobs that ended or were lost, in this order. */
  ended: EndedJob[];
  /** Jobs that were still held. */
  held: string[];
}

/** Reads the reports of the progress file. */
export interface ProgressSource {
  /**
   * @param force - Also read a file that looks unchanged.
   * @returns The reports when the content changed, else null.
   */
  changed(force: boolean): Promise<JobProgress[] | null>;
}

/** Dependencies of {@link LifeSignalLoop}. */
export interface LoopOptions {
  api: Pick<ApiClient, 'request'>;
  /** `projects/<id>/harness/nodes`. */
  nodesPath: string;
  projectId: string;
  leaseIds: readonly string[];
  intervalMs: number;
  /** Ends after this long without a sign of work. */
  noWorkMs: number;
  notes: LeaseNotes;
  progress?: ProgressSource;
  /** Whether the app that started the loop is gone. */
  appGone: () => boolean;
  now: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Tells about something that needs attention while the loop goes on. */
  warn: (line: string) => void;
  random?: () => number;
}

/** A report that was sent. */
interface SentReport extends JobProgress {
  /** When it was sent first. */
  at: number;
  /** When it was sent last. */
  repeatedAt: number;
}

/**
 * What a report is about: a newer report with the same key replaces it.
 *
 * @param report - Report.
 */
export function progressKey(report: JobProgress): string {
  return `${report.leaseId} ${report.progress.unitKey ?? ''}`;
}

/** Keeps jobs alive until they end. */
export class LifeSignalLoop {
  private readonly id = randomUUID();
  private readonly stopping = new AbortController();
  private request = new AbortController();
  private active: string[];
  private readonly ended: EndedJob[] = [];
  /** Reports to send, by what they are about. */
  private readonly pending = new Map<string, JobProgress>();
  private readonly sent = new Map<string, SentReport>();
  /** Last sign of real work. */
  private workAt: number;
  /**
   * Last life signal of each job as Grow stored it right after ours. A later
   * one comes from work of the agent or of a helper.
   */
  private baseline: Map<string, string | null> | null = null;
  private nextSignalAt = 0;

  /**
   * @param options - Dependencies.
   */
  constructor(private readonly options: LoopOptions) {
    this.active = [...new Set(options.leaseIds)];
    this.workAt = options.now();
  }

  /** Ends the loop now (Ctrl+C); the jobs stay claimed. */
  stop(): void {
    this.stopping.abort();
    this.request.abort();
  }

  /**
   * Runs until there is a reason to end.
   *
   * @throws {CliError} Refused by Grow.
   */
  async run(): Promise<LoopEnd> {
    const { now, notes, sleep } = this.options;
    await notes.takeOver(this.active, this.id, now());
    let lookedAt = now();
    let ownerCheckAt = now() + OWNER_CHECK_MS;
    let retryAt = 0;
    let failures = 0;
    /** Since when Grow does not answer. */
    let awaySince: number | null = null;
    while (!this.stopping.signal.aborted) {
      const at = now();
      if (at - lookedAt > SLEPT_MS) this.forgive(at - lookedAt);
      lookedAt = at;
      if (this.options.appGone()) return this.end('app_gone');
      if (at >= ownerCheckAt) {
        ownerCheckAt = at + OWNER_CHECK_MS;
        await this.dropTakenOver();
        if (!this.active.length)
          return this.end(this.ended.length ? 'ended' : 'replaced');
      }
      await this.readProgress(at >= this.nextSignalAt);
      if (at >= retryAt) {
        try {
          await this.sendReports();
          if (now() >= this.nextSignalAt) {
            const reason = await this.signal(awaySince === null);
            if (reason) return this.end(reason);
            if (awaySince !== null) this.forgive(now() - awaySince);
            awaySince = null;
            failures = 0;
          }
        } catch (error) {
          if (this.stopping.signal.aborted) break;
          if (!isOutage(error)) throw error;
          awaySince ??= at;
          // The signal may have arrived without an answer.
          this.baseline = null;
          retryAt =
            now() + reconnectDelay(failures, this.options.random, error);
          failures += 1;
        }
      }
      await sleep(TICK_MS, this.stopping.signal);
    }
    return this.end('interrupted');
  }

  /**
   * Result of the loop.
   *
   * @param reason - Why it ends.
   */
  private end(reason: LoopEndReason): LoopEnd {
    return { reason, ended: this.ended, held: this.active };
  }

  /**
   * Time in which nobody could work or be seen working does not count.
   *
   * @param ms - Length.
   */
  private forgive(ms: number): void {
    this.workAt = Math.min(this.options.now(), this.workAt + ms);
  }

  /** Leaves jobs to a newer loop. */
  private async dropTakenOver(): Promise<void> {
    const taken = await Promise.all(
      this.active.map((id) => this.options.notes.takenOver(id, this.id)),
    );
    this.active = this.active.filter((_, index) => !taken[index]);
  }

  /**
   * Queues the reports of a changed progress file.
   *
   * @param force - Also read a file that looks unchanged.
   */
  private async readProgress(force: boolean): Promise<void> {
    const reports = await this.options.progress?.changed(force);
    if (!reports) return;
    this.workAt = this.options.now();
    this.pending.clear();
    const keys = new Set(reports.map(progressKey));
    for (const key of this.sent.keys())
      if (!keys.has(key)) this.sent.delete(key);
    for (const report of reports) {
      const key = progressKey(report);
      const last = this.sent.get(key)?.progress;
      if (JSON.stringify(last) !== JSON.stringify(report.progress))
        this.pending.set(key, report);
    }
  }

  /**
   * Performs a request that {@link stop} can end.
   *
   * @param method - HTTP method.
   * @param path - Path after `harness/nodes`.
   * @param options - Body or query.
   */
  private call<T>(
    method: string,
    path: string,
    options: Parameters<ApiClient['request']>[2],
  ): Promise<T> {
    this.request = new AbortController();
    return this.options.api.request<T>(
      method,
      `${this.options.nodesPath}${path}`,
      {
        ...options,
        timeoutMs: REQUEST_TIMEOUT_MS,
        signal: this.request.signal,
      },
    );
  }

  /** Sends new reports, and repeats those that name working sub-agents. */
  private async sendReports(): Promise<void> {
    for (const [key, report] of [...this.pending]) {
      await this.sendReport(report);
      this.pending.delete(key);
      const at = this.options.now();
      this.sent.set(key, { ...report, at, repeatedAt: at });
    }
    for (const report of this.sent.values()) {
      const now = this.options.now();
      if (
        now - report.repeatedAt < AGENTS_REPEAT_MS ||
        !report.progress.agents?.some((agent) => agent.state === 'working')
      )
        continue;
      // It keeps its time: nothing new happened.
      await this.sendReport(report, new Date(report.at).toISOString());
      report.repeatedAt = now;
    }
  }

  /**
   * Sends one report with a life signal of its job.
   *
   * @param report - Report.
   * @param updatedAt - Time of a repeated report.
   */
  private async sendReport(
    report: JobProgress,
    updatedAt?: string,
  ): Promise<void> {
    if (!this.active.includes(report.leaseId)) return;
    this.baseline = null;
    const progress = { ...report.progress, ...(updatedAt && { updatedAt }) };
    try {
      await this.call(
        'POST',
        `/${encodeURIComponent(report.leaseId)}/heartbeat`,
        { body: { progress } },
      );
    } catch (error) {
      if (
        isOutage(error) ||
        !(error instanceof CliError) ||
        error.exitCode !== EXIT_CODES.remote
      )
        throw error;
      // Mostly a job that is not held any more: the next life signal, sent
      // right now, tells.
      this.nextSignalAt = 0;
      if (error.status === 400 || error.status === 413)
        this.options.warn(
          `Grow refused the progress of ${report.leaseId}: ${errorFacts(error).message}`,
        );
    }
  }

  /**
   * One life signal for all jobs.
   *
   * @param mayEnd - Whether the time without work counts now.
   * @returns Why the loop ends, or null.
   */
  private async signal(mayEnd: boolean): Promise<LoopEndReason | null> {
    const { now, notes, noWorkMs, intervalMs, projectId } = this.options;
    const seen = await notes.lastWork([...this.active, projectId]);
    if (seen <= now()) this.workAt = Math.max(this.workAt, seen);
    // Ask Grow only when this computer saw no work for a while.
    const quiet = (): boolean => now() - this.workAt >= noWorkMs / 2;
    if (quiet() && (await this.workedElsewhere())) this.workAt = now();
    if (mayEnd && now() - this.workAt >= noWorkMs) return 'no_work';

    const result = await this.call<HarnessHeartbeatBatchResult>(
      'POST',
      '/heartbeat-batch',
      { body: { leaseIds: this.active } },
    );
    // A little early at random, so that not all computers call at once.
    const random = this.options.random ?? Math.random;
    this.nextSignalAt = now() + Math.round(intervalMs * (1 - random() * 0.1));
    if (result?.waitingForOwner?.length) this.workAt = now();
    for (const job of result?.lost ?? []) {
      if (!this.active.includes(job.leaseId)) continue;
      this.active = this.active.filter((id) => id !== job.leaseId);
      this.ended.push(job);
      if (this.active.length && job.status !== 'accepted')
        this.options.warn(lostLine(job));
    }
    if (!this.active.length) return 'ended';
    this.baseline = quiet() ? await this.signalTimes() : null;
    return null;
  }

  /** Whether Grow saw work on a job since our last life signal. */
  private async workedElsewhere(): Promise<boolean> {
    const before = this.baseline;
    if (!before) return false;
    const times = await this.signalTimes();
    return this.active.some(
      (id) =>
        times?.get(id) && before.has(id) && times.get(id) !== before.get(id),
    );
  }

  /**
   * Last life signal of the jobs as Grow knows it.
   *
   * @returns Times by job, or null when Grow does not tell.
   */
  private async signalTimes(): Promise<Map<string, string | null> | null> {
    const times = new Map<string, string | null>();
    let cursor: string | undefined;
    try {
      for (let page = 0; page < PAGES_MAX; page += 1) {
        const answer = await this.call<{
          leases?: HarnessNodeLease[];
          nextCursor?: string | null;
        }>('GET', '', { query: { status: 'claimed', limit: 100, cursor } });
        for (const lease of answer?.leases ?? [])
          if (this.active.includes(lease.leaseId))
            times.set(lease.leaseId, lease.lastHeartbeatAt);
        cursor = answer?.nextCursor ?? undefined;
        if (!cursor || times.size === this.active.length) break;
      }
      return times;
    } catch (error) {
      if (isOutage(error)) throw error;
      return null;
    }
  }
}

/** Plain words for the status of a job that is not held any more. */
const STATUS_WORDS: Record<HarnessLeaseStatus | 'not_found', string> = {
  accepted: 'is done (accepted)',
  claimable: 'was given back and can be claimed again',
  claimed: 'is held by another connection (another sign-in)',
  expired: 'has expired',
  released: 'was released',
  failed: 'has failed',
  cancelled: 'was cancelled',
  fell_back: 'was taken over by Grow',
  not_found: 'does not exist any more',
};

/**
 * What happened to a job.
 *
 * @param job - Ended job.
 */
export function endedWords(job: EndedJob): string {
  return `${job.leaseId} ${STATUS_WORDS[job.status] ?? `is ${job.status}`}`;
}

/**
 * What to do about a job that is not held any more. An app that claimed over
 * its own MCP sign-in holds the job with that connection, not with the CLI.
 *
 * @param job - Lost job.
 */
export function lostLine(job: EndedJob): string {
  return job.status === 'claimed'
    ? `Job ${endedWords(job)}. If you claimed it over MCP, keep it alive with grow_heartbeat_nodes; else stop working on it.`
    : `Job ${endedWords(job)}. Stop working on it and do not submit it.`;
}
