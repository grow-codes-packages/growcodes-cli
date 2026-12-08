/**
 * Cross-process file lock (exclusive create of a lock file). Used around the
 * OAuth refresh: refresh tokens rotate on every use, and a reused refresh
 * token revokes the whole grant, so only one `growcodes` process (for
 * example one of the agents `growcodes listen` starts) may refresh at a time.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { CliError, EXIT_CODES } from './errors.js';

/** Options of {@link withFileLock}. */
export interface FileLockOptions {
  /** Give up after this long (default 30 s). */
  timeoutMs?: number;
  /** A lock file older than this is left over from a crashed process (default 30 s). */
  staleMs?: number;
  /** Pause between attempts (default 50 ms, jittered). */
  retryMs?: number;
}

/**
 * Sleeps with real time (locks are about other processes, not the fake clock).
 *
 * @param ms - Milliseconds.
 */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Tries to create the lock file.
 *
 * @param file - Lock file.
 * @returns True when this process now holds the lock.
 */
async function tryAcquire(file: string): Promise<boolean> {
  try {
    const handle = await fs.open(file, 'wx', 0o600);
    await handle.writeFile(`${process.pid} ${new Date().toISOString()}\n`);
    await handle.close();
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Windows answers EPERM/EBUSY/EACCES while another process is deleting
    // the same lock file (pending delete): the lock is still busy, retry.
    if (
      code === 'EEXIST' ||
      (process.platform === 'win32' &&
        (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'))
    )
      return false;
    throw error;
  }
}

/**
 * Removes a lock file left by a process that died while holding it.
 *
 * @param file - Lock file.
 * @param staleMs - Age after which the lock counts as stale.
 */
async function clearStale(file: string, staleMs: number): Promise<void> {
  try {
    const stat = await fs.stat(file);
    if (Date.now() - stat.mtimeMs > staleMs) await fs.rm(file, { force: true });
  } catch {
    // gone already
  }
}

/**
 * Runs `fn` while holding an exclusive lock file.
 *
 * @param file - Lock file path (its directory is created).
 * @param fn - Work to do under the lock.
 * @param options - Timeouts.
 */
export async function withFileLock<T>(
  file: string,
  fn: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const staleMs = options.staleMs ?? 30_000;
  const retryMs = options.retryMs ?? 50;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + timeoutMs;
  while (!(await tryAcquire(file))) {
    if (Date.now() >= deadline) {
      throw new CliError(
        `Another growcodes process holds ${path.basename(file)}; try again`,
        'lock_timeout',
        EXIT_CODES.remote,
      );
    }
    await clearStale(file, staleMs);
    await pause(retryMs / 2 + Math.random() * retryMs);
  }
  try {
    return await fn();
  } finally {
    await fs.rm(file, { force: true }).catch(() => undefined);
  }
}
