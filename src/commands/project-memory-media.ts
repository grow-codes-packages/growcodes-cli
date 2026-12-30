/**
 * Local files and private Project Memory downloads.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { CliError, EXIT_CODES, usageError } from '../errors.js';
import { ensureDir } from '../fs-utils.js';
import { localPath } from './helpers.js';
import type { CommandContext } from './types.js';

/** Max decoded size, shared by images and videos. */
const MEDIA_MAX_BYTES = 15 * 1024 * 1024;

/** The API verifies the contents before storing the upload. */
const MEDIA_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

/** Only a single-entry GET includes the temporary link. */
export interface MemoryMedia {
  kind: 'image' | 'video';
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  url?: string;
}

/** Reads a named local image or video, refusing oversize files before buffering them. */
export async function uploadMedia(ctx: CommandContext, file: string) {
  const mimeType = MEDIA_TYPES[path.extname(file).toLowerCase()];
  if (!mimeType)
    throw usageError('--media needs a JPEG, PNG, GIF, WebP, MP4 or WebM file');
  const source = localPath(ctx, file);
  const stat = await fs.stat(source).catch(() => null);
  if (!stat?.isFile()) throw usageError('Cannot read the --media file');
  if (stat.size < 1 || stat.size > MEDIA_MAX_BYTES)
    throw usageError('--media must be a non-empty file of at most 15 MiB');
  const bytes = await fs.readFile(source).catch(() => null);
  if (bytes?.length !== stat.size)
    throw usageError(
      'Cannot read the --media file or it changed during upload',
    );
  return {
    fileName: path.basename(file),
    mimeType,
    base64: bytes.toString('base64'),
  };
}

/**
 * Downloads directly from private storage, with no Platform credentials or redirects.
 * Bound the bytes before buffering and never surface signed URLs in error messages.
 */
async function download(
  ctx: CommandContext,
  media: MemoryMedia,
): Promise<Buffer> {
  const { sizeBytes } = media;
  try {
    const url = new URL(media.url ?? '');
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes < 1 ||
      sizeBytes > MEDIA_MAX_BYTES
    )
      throw new Error();
    const response = await ctx.rt.fetch(url, {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error();
    }
    const reader = response.body.getReader();
    const bytes = Buffer.alloc(sizeBytes);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > sizeBytes) {
        await reader.cancel();
        throw new Error();
      }
      bytes.set(value, offset);
      offset += value.length;
    }
    if (offset !== sizeBytes) throw new Error();
    return bytes;
  } catch {
    throw new CliError(
      'Could not download the complete attachment. Run memory get again for a fresh link.',
      'project_memory_download_failed',
      EXIT_CODES.remote,
    );
  }
}

/** Writes only to a new path supplied by the caller, ignoring the remote file name. */
export async function saveMedia(
  ctx: CommandContext,
  media: MemoryMedia | null,
  out: string,
) {
  if (!media) throw usageError('This memory has no attachment to save');
  const file = localPath(ctx, out);
  const data = await download(ctx, media);
  await ensureDir(path.dirname(file));
  try {
    await fs.writeFile(file, data, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw usageError(
        '--out must name a new file. The existing file was left unchanged.',
      );
    throw error;
  }
}
