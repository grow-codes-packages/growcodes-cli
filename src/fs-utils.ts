/**
 * Small filesystem helpers: atomic writes with restrictive modes, tolerant
 * JSON reads, and recursive copies for skill installation.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { CliError, EXIT_CODES } from './errors.js';

/**
 * Creates a directory (and parents) with the given mode.
 *
 * @param dir - Directory path.
 * @param mode - POSIX mode for new directories.
 */
export async function ensureDir(dir: string, mode = 0o700): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode });
}

/**
 * Writes a file atomically (temp file + rename) with a POSIX mode.
 *
 * @param file - Destination.
 * @param content - Text or bytes.
 * @param mode - POSIX mode (0600 for secrets).
 */
export async function writeFileAtomic(
  file: string,
  content: string | Uint8Array,
  mode = 0o600,
): Promise<void> {
  await ensureDir(path.dirname(file), 0o700);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, content, { mode });
  try {
    await fs.chmod(tmp, mode);
  } catch {
    // Windows ignores POSIX modes.
  }
  await fs.rename(tmp, file);
}

/**
 * Reads a file, returning null when it does not exist.
 *
 * @param file - File path.
 */
export async function readTextIfExists(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Reads and parses a JSON object file (missing → null). A file that is not a
 * JSON object is reported instead of silently overwritten.
 *
 * @param file - File path.
 */
export async function readJsonObject(
  file: string,
): Promise<Record<string, unknown> | null> {
  const text = await readTextIfExists(file);
  if (text === null || text.trim() === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new CliError(
      `${file} is not valid JSON; fix or move it and run again`,
      'invalid_config_file',
      EXIT_CODES.remote,
    );
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CliError(
      `${file} must contain a JSON object`,
      'invalid_config_file',
      EXIT_CODES.remote,
    );
  }
  return parsed as Record<string, unknown>;
}

/**
 * Whether a path exists.
 *
 * @param target - Path.
 */
export async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copies a directory tree (files only, no symlinks followed).
 *
 * @param from - Source directory.
 * @param to - Destination directory (created).
 * @returns Number of files copied.
 */
export async function copyDir(from: string, to: string): Promise<number> {
  await ensureDir(to, 0o755);
  let count = 0;
  for (const entry of await fs.readdir(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dest = path.join(to, entry.name);
    if (entry.isDirectory()) count += await copyDir(src, dest);
    else if (entry.isFile()) {
      await fs.copyFile(src, dest);
      count++;
    }
  }
  return count;
}

/**
 * Keeps one `.bak` copy of a config file before the CLI rewrites it.
 *
 * @param file - File to back up (ignored when missing).
 */
export async function backupOnce(file: string): Promise<string | null> {
  if (!(await pathExists(file))) return null;
  const backup = `${file}.growcodes.bak`;
  await fs.copyFile(file, backup);
  return backup;
}
