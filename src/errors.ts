/**
 * Structured CLI errors with stable machine-readable codes and exit codes.
 */
import { redactSecrets } from './redact.js';

/** Process exit codes. */
export const EXIT_CODES = {
  ok: 0,
  remote: 1,
  usage: 2,
  auth: 3,
  blocked: 4,
} as const;

/** A failure the CLI reports to the user (never contains secrets). */
export class CliError extends Error {
  readonly code: string;
  readonly exitCode: number;
  readonly status?: number;
  readonly details?: unknown;
  /** Names the failed request for support, when the server sent it. */
  readonly traceId?: string;
  /** How long the server asked to wait before the next try. */
  readonly retryAfterMs?: number;

  /**
   * Creates a CLI error.
   *
   * @param message - Human-readable, secret-free message.
   * @param code - Stable machine-readable code.
   * @param exitCode - Process exit code.
   * @param extra - Optional HTTP status, details, trace ID and wait time.
   */
  constructor(
    message: string,
    code = 'invalid_argument',
    exitCode: number = EXIT_CODES.usage,
    extra: {
      status?: number;
      details?: unknown;
      traceId?: string;
      retryAfterMs?: number;
    } = {},
  ) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = exitCode;
    this.status = extra.status;
    this.details = extra.details;
    this.traceId = extra.traceId;
    this.retryAfterMs = extra.retryAfterMs;
  }
}

/**
 * Shorthand for a usage error (exit code 2).
 *
 * @param message - What was wrong with the command line.
 */
export function usageError(message: string): CliError {
  return new CliError(message, 'invalid_argument', EXIT_CODES.usage);
}

/**
 * Shorthand for a missing or expired login (exit code 3).
 *
 * @param message - What the user should do.
 */
export function authError(
  message = 'Not logged in. Run `growcodes login`.',
): CliError {
  return new CliError(message, 'not_authenticated', EXIT_CODES.auth);
}

/**
 * Message and trace ID of any thrown value, safe to print.
 *
 * @param error - Thrown value.
 */
export function errorFacts(error: unknown): {
  message: string;
  traceId?: string;
} {
  const message = redactSecrets((error as Error)?.message ?? String(error));
  return error instanceof CliError && error.traceId
    ? { message, traceId: error.traceId }
    : { message };
}

/**
 * One line of text for an error, with its trace ID when there is one.
 *
 * @param facts - Message and trace ID.
 */
export function errorLine(facts: {
  message?: unknown;
  traceId?: unknown;
}): string {
  return `${String(facts.message)}${facts.traceId ? ` (Trace ID: ${String(facts.traceId)})` : ''}`;
}
