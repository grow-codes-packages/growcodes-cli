/**
 * What a waiting command does while Grow cannot be reached, for example during
 * a release: which failures pass, how long to pause before the next try, and
 * one line when the connection is lost and one when it is back (GRO-3389).
 */
import { CliError, EXIT_CODES, errorFacts } from '../errors.js';

/** Pauses between two tries (milliseconds). */
export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;

/** Longest `Retry-After` that is respected (a timer cannot hold much more). */
const RETRY_AFTER_MAX_MS = 24 * 60 * 60 * 1000;

/** HTTP statuses below 500 that pass by themselves. */
const PASSING_STATUS = new Set([408, 425, 429]);

/**
 * Whether a failure passes by itself: no connection, a server that restarts,
 * or too many requests. A refusal (signed out, no rights, wrong project,
 * version too old) does not.
 *
 * @param error - Thrown value.
 */
export function isOutage(error: unknown): boolean {
  if (!(error instanceof CliError) || error.exitCode !== EXIT_CODES.remote)
    return false;
  const { status } = error;
  if (status === undefined || status >= 500 || PASSING_STATUS.has(status))
    return true;
  // A proxy without a server behind it; the Platform names its reason.
  return status === 404 && error.code === 'http_404';
}

/**
 * Pause before the next try: doubles from 1 s to 30 s, with a random part so
 * that not every client comes back in the same moment. Never shorter than the
 * wait time the server asked for.
 *
 * @param attempt - Failed tries before this one (0 = first pause).
 * @param random - Random source (0 to 1).
 * @param error - Failure that may carry a wait time.
 */
export function reconnectDelay(
  attempt: number,
  random: () => number = Math.random,
  error?: unknown,
): number {
  const base = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** attempt);
  const asked = error instanceof CliError ? (error.retryAfterMs ?? 0) : 0;
  return Math.max(
    Math.round(base * (0.5 + random() * 0.5)),
    Math.min(asked, RETRY_AFTER_MAX_MS) + (asked ? random() * 1000 : 0),
  );
}

/**
 * Why there is no connection, in one short line (a proxy may answer with a
 * whole HTML page).
 *
 * @param error - Failure.
 */
function outageFacts(error: unknown): { message: string; traceId?: string } {
  const facts = errorFacts(error);
  const status = error instanceof CliError ? error.status : undefined;
  const message =
    status !== undefined && status !== 429
      ? `Grow answered with HTTP ${status}`
      : facts.message.split('\n')[0].slice(0, 200);
  return { ...facts, message };
}

/** Knows whether Grow can be reached and tells the user once per change. */
export class ConnectionMonitor {
  private down = false;

  /**
   * @param report - Gets `connection_lost` and `connection_back` in turn.
   */
  constructor(
    private readonly report: (
      name: 'connection_lost' | 'connection_back',
      data: Record<string, unknown>,
    ) => void = () => undefined,
  ) {}

  /** Whether the last try failed. */
  get lost(): boolean {
    return this.down;
  }

  /**
   * A try failed.
   *
   * @param error - Failure.
   */
  failed(error: unknown): void {
    if (this.down) return;
    this.down = true;
    this.report('connection_lost', outageFacts(error));
  }

  /** Grow answered. */
  answered(): void {
    if (!this.down) return;
    this.down = false;
    this.report('connection_back', {});
  }
}

/**
 * The line for a change of the connection.
 *
 * @param name - `connection_lost` or `connection_back`.
 * @param data - Details of the event.
 */
export function describeConnection(
  name: string,
  data: Record<string, unknown>,
): string {
  if (name === 'connection_back')
    return 'Connection to Grow is back; still listening.';
  const reason = String(data.message).replace(/\.$/, '');
  return `Connection to Grow lost (${reason}${data.traceId ? `, Trace ID: ${String(data.traceId)}` : ''}). Trying again until it is back. Ctrl+C stops.`;
}
