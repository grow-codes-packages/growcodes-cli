/**
 * The progress file of a `workflow heartbeat --loop`: read again whenever it
 * changed.
 */
import fs from 'node:fs/promises';
import { errorFacts } from '../errors.js';
import type { ProgressSource } from './loop.js';
import { decodeText, parseProgress, type JobProgress } from './progress.js';

/** Watches one progress file. */
export class ProgressFile implements ProgressSource {
  /** Time and size of the file at the last read. */
  private stamp = '';
  /** Content that was used last. */
  private used: string | null = null;
  /** Content with a mistake, seen once: it may be half written. */
  private suspect: string | null = null;
  /** Content the user was told about. */
  private reported: string | null = null;

  /**
   * @param file - Absolute path.
   * @param leaseIds - Jobs of the loop.
   * @param warn - Tells about a mistake in the file.
   */
  constructor(
    private readonly file: string,
    private readonly leaseIds: readonly string[],
    private readonly warn: (line: string) => void,
  ) {}

  /** @inheritdoc */
  async changed(force: boolean): Promise<JobProgress[] | null> {
    let text: string;
    try {
      const stat = await fs.stat(this.file);
      const stamp = `${stat.mtimeMs} ${stat.size}`;
      if (!force && stamp === this.stamp && this.suspect === null) return null;
      text = decodeText(await fs.readFile(this.file));
      this.stamp = stamp;
    } catch {
      // Not there yet, or being replaced right now.
      return null;
    }
    if (text === this.used || !text.trim()) {
      this.suspect = null;
      return null;
    }
    try {
      const reports = parseProgress(text, this.leaseIds);
      this.used = text;
      this.suspect = null;
      return reports;
    } catch (error) {
      if (text !== this.suspect) {
        this.suspect = text;
        return null;
      }
      this.suspect = null;
      if (text !== this.reported) {
        this.reported = text;
        this.warn(
          `${errorFacts(error).message}. The life signals go on. Correct ${this.file}.`,
        );
      }
      return null;
    }
  }
}
