/**
 * Helpers shared by command handlers.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { flagBool } from '../args.js';
import { CliError, EXIT_CODES, usageError } from '../errors.js';
import { readAllBytes, readAllText } from '../runtime.js';
import type { CommandContext } from './types.js';

/**
 * Returns a required positional argument.
 *
 * @param ctx - Command context.
 * @param index - Position after the command words.
 * @param name - Name for the error message.
 */
export function requireArg(
  ctx: CommandContext,
  index: number,
  name: string,
): string {
  const value = ctx.args.positionals[index];
  if (value === undefined || value === '')
    throw usageError(`Missing <${name}>`);
  return value;
}

/**
 * Encodes one URL path segment (ids, service names, entity keys).
 *
 * @param value - Raw segment.
 */
export function seg(value: string): string {
  if (value === '.' || value === '..')
    throw usageError(`Invalid value: ${value}`);
  return encodeURIComponent(value);
}

/**
 * Resolves a path relative to the working directory.
 *
 * @param ctx - Command context.
 * @param file - Path argument.
 */
export function localPath(ctx: CommandContext, file: string): string {
  return path.resolve(ctx.rt.cwd, file);
}

/**
 * Reads text from a file path or stdin (`-`).
 *
 * @param ctx - Command context.
 * @param source - File path, `-`, or undefined (stdin when piped).
 * @param what - Description for errors.
 */
export async function readTextInput(
  ctx: CommandContext,
  source: string | undefined,
  what: string,
): Promise<string> {
  if (source === undefined || source === '-') {
    if (source === undefined && ctx.rt.io.stdinIsTTY) {
      throw usageError(
        `Provide ${what} with --file <path> or pipe it on stdin`,
      );
    }
    return readAllText(ctx.rt.io.stdin);
  }
  try {
    return await fs.readFile(localPath(ctx, source), 'utf8');
  } catch {
    throw usageError(`Cannot read ${source}`);
  }
}

/**
 * Reads bytes from a file path or stdin (`-`).
 *
 * @param ctx - Command context.
 * @param source - File path or `-`.
 */
export async function readBytesInput(
  ctx: CommandContext,
  source: string,
): Promise<Buffer> {
  if (source === '-') return readAllBytes(ctx.rt.io.stdin);
  try {
    return await fs.readFile(localPath(ctx, source));
  } catch {
    throw usageError(`Cannot read ${source}`);
  }
}

/**
 * Parses JSON input with a clear error.
 *
 * @param text - JSON text.
 * @param what - Description for errors.
 */
export function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw usageError(`${what} is not valid JSON`);
  }
}

/**
 * Requires `--yes` for destructive actions.
 *
 * @param ctx - Command context.
 * @param action - What will happen.
 */
export function requireConfirm(ctx: CommandContext, action: string): void {
  if (!flagBool(ctx.args.flags, 'yes')) {
    throw new CliError(
      `${action}. Re-run with --yes to confirm.`,
      'confirmation_required',
      EXIT_CODES.usage,
    );
  }
}

/** `--yes` flag declaration. */
export const YES_FLAG = {
  yes: {
    type: 'boolean' as const,
    alias: 'y',
    description: 'Confirm a destructive action',
  },
};

/** `--file` flag declaration. */
export const FILE_FLAG = {
  file: {
    type: 'string' as const,
    alias: 'f',
    description: 'Read input from a file (- = stdin)',
  },
};
