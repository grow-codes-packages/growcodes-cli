/**
 * Output rendering: JSON for `--json`, readable text otherwise. Everything
 * printed passes through secret redaction.
 */
import { CliError } from './errors.js';
import { redactSecrets, redactValue } from './redact.js';
import type { TextSink } from './runtime.js';

/** Printer bound to the selected output mode. */
export interface Output {
  json: boolean;
  /**
   * Prints a command result.
   *
   * @param value - Result data (printed as JSON with --json).
   * @param plain - Optional plain-text renderer.
   */
  result(value: unknown, plain?: (value: unknown) => string): void;
  /**
   * Prints an informational line to stderr (keeps stdout machine-readable).
   *
   * @param text - Message.
   */
  info(text: string): void;
  /**
   * Prints raw text to stdout (file contents, logs).
   *
   * @param text - Text.
   */
  raw(text: string): void;
}

/**
 * Renders a scalar for plain output.
 *
 * @param value - Any value.
 */
function scalar(value: unknown): string {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * Renders rows as an aligned text table.
 *
 * @param rows - Objects to show.
 * @param columns - Keys to show, in order.
 */
export function renderTable(
  rows: ReadonlyArray<Record<string, unknown>>,
  columns: readonly string[],
): string {
  if (rows.length === 0) return '(none)';
  const cells = rows.map((row) => columns.map((col) => scalar(row[col])));
  const widths = columns.map((col, i) =>
    Math.min(60, Math.max(col.length, ...cells.map((r) => r[i].length))),
  );
  const line = (values: string[]): string =>
    values
      .map((v, i) =>
        v.length > widths[i]
          ? `${v.slice(0, widths[i] - 1)}…`
          : v.padEnd(widths[i]),
      )
      .join('  ')
      .trimEnd();
  return [line(columns.map((c) => c.toUpperCase())), ...cells.map(line)].join(
    '\n',
  );
}

/**
 * Generic plain renderer: tables for arrays of objects, `key: value` lines
 * for objects.
 *
 * @param value - Any value.
 */
export function renderPlain(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    if (
      value.every(
        (item) => item && typeof item === 'object' && !Array.isArray(item),
      )
    ) {
      const keys = [
        ...new Set(value.flatMap((item) => Object.keys(item as object))),
      ]
        .filter((key) =>
          value.every((item) => {
            const v = (item as Record<string, unknown>)[key];
            return v === null || v === undefined || typeof v !== 'object';
          }),
        )
        .slice(0, 6);
      return renderTable(value as Record<string, unknown>[], keys);
    }
    return value.map(scalar).join('\n');
  }
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${key}: ${scalar(item)}`)
      .join('\n');
  }
  return scalar(value);
}

/**
 * Creates the printer.
 *
 * @param stdout - Standard output.
 * @param stderr - Standard error.
 * @param json - Whether `--json` is on.
 */
export function createOutput(
  stdout: TextSink,
  stderr: TextSink,
  json: boolean,
): Output {
  return {
    json,
    result(value, plain) {
      const safe = redactValue(value);
      const text = json
        ? JSON.stringify(safe ?? null, null, 2)
        : (plain ?? renderPlain)(safe);
      stdout.write(text.endsWith('\n') ? text : `${text}\n`);
    },
    info(text) {
      if (!json) stderr.write(`${redactSecrets(text)}\n`);
    },
    raw(text) {
      stdout.write(redactSecrets(text));
    },
  };
}

/**
 * Formats an error for stderr (JSON with --json).
 *
 * @param error - Thrown value.
 * @param json - Whether `--json` is on.
 */
export function formatError(error: unknown, json: boolean): string {
  const cli = error instanceof CliError ? error : null;
  const message = redactSecrets(
    error instanceof Error ? error.message : String(error),
  );
  if (json) {
    return JSON.stringify({
      error: {
        code: cli?.code ?? 'internal_error',
        message,
        ...(cli?.status ? { status: cli.status } : {}),
        ...(cli?.details !== undefined
          ? { details: redactValue(cli.details) }
          : {}),
        ...(cli?.traceId ? { traceId: cli.traceId } : {}),
      },
    });
  }
  const details =
    cli?.details !== undefined
      ? `\n${redactSecrets(JSON.stringify(cli.details, null, 2))}`
      : '';
  const trace = cli?.traceId ? `\nTrace ID: ${cli.traceId}` : '';
  return `error: ${message}${cli && cli.code !== 'invalid_argument' ? ` (${cli.code})` : ''}${details}${trace}`;
}
