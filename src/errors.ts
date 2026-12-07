/**
 * Structured CLI errors with stable machine-readable codes and exit codes.
 */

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

  /**
   * Creates a CLI error.
   *
   * @param message - Human-readable, secret-free message.
   * @param code - Stable machine-readable code.
   * @param exitCode - Process exit code.
   * @param extra - Optional HTTP status and details.
   */
  constructor(
    message: string,
    code = 'invalid_argument',
    exitCode: number = EXIT_CODES.usage,
    extra: { status?: number; details?: unknown } = {},
  ) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.exitCode = exitCode;
    this.status = extra.status;
    this.details = extra.details;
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
