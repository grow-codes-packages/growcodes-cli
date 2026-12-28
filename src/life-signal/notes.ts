/**
 * Small notes that `growcodes` processes of one computer leave for each other
 * in `<configDir>/leases`, so that one `workflow heartbeat --loop` knows
 *
 * - how often a job wants a life signal (only the claim says it),
 * - when an agent last worked with `growcodes` (a sign of real work),
 * - whether a newer loop took over a job (then the older one ends).
 *
 * Nothing secret is in them, and a note that cannot be written or read never
 * fails a command.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureDir } from '../fs-utils.js';

/** Notes are removed after this: no job lives longer than 7 days. */
const KEEP_MS = 8 * 24 * 60 * 60 * 1000;

/** Ids that are safe as a file name. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Kinds of notes: `<id>.<kind>`. */
type NoteKind = 'interval' | 'loop' | 'work';

/** Reads and writes the notes. */
export class LeaseNotes {
  private readonly dir: string;

  /**
   * @param configDir - CLI config directory.
   */
  constructor(configDir: string) {
    this.dir = path.join(configDir, 'leases');
  }

  /**
   * Writes a note.
   *
   * @param id - Lease or project id.
   * @param kind - Kind.
   * @param text - Content.
   */
  private async write(id: string, kind: NoteKind, text: string): Promise<void> {
    if (!SAFE_ID.test(id)) return;
    try {
      await ensureDir(this.dir);
      await fs.writeFile(path.join(this.dir, `${id}.${kind}`), text, {
        mode: 0o600,
      });
    } catch {
      // Best effort.
    }
  }

  /**
   * Reads a note.
   *
   * @param id - Lease or project id.
   * @param kind - Kind.
   * @returns Content, or null.
   */
  private async read(id: string, kind: NoteKind): Promise<string | null> {
    if (!SAFE_ID.test(id)) return null;
    try {
      return await fs.readFile(path.join(this.dir, `${id}.${kind}`), 'utf8');
    } catch {
      return null;
    }
  }

  /**
   * Remembers how often a job wants a life signal.
   *
   * @param leaseId - Job.
   * @param seconds - `heartbeatIntervalSeconds` of the claim.
   */
  async saveInterval(leaseId: string, seconds: unknown): Promise<void> {
    if (typeof seconds === 'number' && seconds > 0)
      await this.write(leaseId, 'interval', String(seconds));
  }

  /**
   * Shortest known interval of some jobs.
   *
   * @param leaseIds - Jobs.
   * @returns Seconds, or null when a job is not known.
   */
  async interval(leaseIds: readonly string[]): Promise<number | null> {
    const values = await Promise.all(
      leaseIds.map(async (id) => Number(await this.read(id, 'interval'))),
    );
    return values.every((value) => value > 0) ? Math.min(...values) : null;
  }

  /**
   * An agent works with `growcodes` now.
   *
   * @param id - Lease id, or project id for a call that names no lease.
   * @param now - Clock.
   */
  async worked(id: string, now: number): Promise<void> {
    await this.write(id, 'work', String(now));
  }

  /**
   * When an agent last worked.
   *
   * @param ids - Lease and project ids.
   * @returns Epoch ms, 0 when never.
   */
  async lastWork(ids: readonly string[]): Promise<number> {
    const times = await Promise.all(
      ids.map(async (id) => Number(await this.read(id, 'work')) || 0),
    );
    return Math.max(0, ...times);
  }

  /**
   * Makes a loop the only one of these jobs and removes old notes.
   *
   * @param leaseIds - Jobs.
   * @param loopId - Id of the loop.
   * @param now - Clock.
   */
  async takeOver(
    leaseIds: readonly string[],
    loopId: string,
    now: number,
  ): Promise<void> {
    await this.prune(now);
    await Promise.all(leaseIds.map((id) => this.write(id, 'loop', loopId)));
  }

  /**
   * Whether a newer loop took over a job.
   *
   * @param leaseId - Job.
   * @param loopId - Id of the asking loop.
   */
  async takenOver(leaseId: string, loopId: string): Promise<boolean> {
    // Empty: the other process is writing it right now.
    const owner = await this.read(leaseId, 'loop');
    return !!owner && owner !== loopId;
  }

  /**
   * Removes notes of jobs that ended long ago.
   *
   * @param now - Clock.
   */
  private async prune(now: number): Promise<void> {
    try {
      for (const name of await fs.readdir(this.dir)) {
        const file = path.join(this.dir, name);
        if (now - (await fs.stat(file)).mtimeMs > KEEP_MS)
          await fs.rm(file, { force: true });
      }
    } catch {
      // Best effort.
    }
  }
}
