/**
 * The Grow Codes skills pack (`skills/` in the repository and the npm
 * package). Files are listed and checksummed in manifest.json;
 * the CLI refuses to install a file whose checksum does not match.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CliError, EXIT_CODES } from '../errors.js';
import { pathExists, readJsonObject } from '../fs-utils.js';

/** Harness keys in the manifest. */
export type PackHarness = 'claude' | 'codex' | 'antigravity' | 'agentskills';

/** Parsed manifest.json (only the fields the CLI uses). */
export interface PackManifest {
  name: string;
  version: string;
  mcpServerName: string;
  mcpUrl: string;
  skills: Array<{
    name: string;
    description?: string;
    antigravity?: { kind: string; trigger?: string; path: string };
  }>;
  harnesses: Record<PackHarness, { files: string[] }>;
  sha256: Record<string, string>;
}

/** A located pack. */
export interface SkillsPack {
  root: string;
  manifest: PackManifest;
}

/**
 * Finds the pack: `<packageRoot>/skills` (shipped in the npm package and
 * present in a repository checkout), or an explicit dir.
 *
 * @param packageRoot - CLI package root.
 * @param override - Explicit pack directory.
 */
export async function locatePack(
  packageRoot: string,
  override?: string,
): Promise<SkillsPack | null> {
  const candidates = override ? [override] : [path.join(packageRoot, 'skills')];
  for (const root of candidates) {
    const manifestFile = path.join(root, 'manifest.json');
    if (!(await pathExists(manifestFile))) continue;
    const manifest = (await readJsonObject(
      manifestFile,
    )) as unknown as PackManifest;
    if (!manifest?.harnesses || !manifest.sha256) {
      throw new CliError(
        `${manifestFile} is not a skills pack manifest`,
        'invalid_skills_pack',
        EXIT_CODES.remote,
      );
    }
    return { root, manifest };
  }
  if (override)
    throw new CliError(
      `No skills pack manifest in ${override}`,
      'invalid_skills_pack',
      EXIT_CODES.usage,
    );
  return null;
}

/**
 * Reads a pack file and verifies its sha256 against the manifest.
 *
 * @param pack - Located pack.
 * @param rel - Path relative to the pack root (forward slashes).
 */
export async function readPackFile(
  pack: SkillsPack,
  rel: string,
): Promise<Buffer> {
  if (rel.split('/').includes('..') || path.isAbsolute(rel)) {
    throw new CliError(
      `Unsafe pack path ${rel}`,
      'invalid_skills_pack',
      EXIT_CODES.remote,
    );
  }
  const bytes = await fs.readFile(path.join(pack.root, ...rel.split('/')));
  const expected = pack.manifest.sha256[rel];
  const actual = crypto.createHash('sha256').update(bytes).digest('hex');
  if (!expected || expected !== actual) {
    throw new CliError(
      `Checksum mismatch for skills pack file ${rel}`,
      'skills_checksum_mismatch',
      EXIT_CODES.remote,
    );
  }
  return bytes;
}

/**
 * Lists the skill directories of a harness layout: `<prefix><name>/…` →
 * `{name, files: [{rel, inner}]}`.
 *
 * @param pack - Located pack.
 * @param harness - Harness key.
 * @param prefix - Layout prefix, e.g. `claude/skills/`.
 */
export function skillDirs(
  pack: SkillsPack,
  harness: PackHarness,
  prefix: string,
): Array<{ name: string; files: Array<{ rel: string; inner: string }> }> {
  const byName = new Map<string, Array<{ rel: string; inner: string }>>();
  for (const rel of pack.manifest.harnesses[harness]?.files ?? []) {
    if (!rel.startsWith(prefix)) continue;
    const [name, ...rest] = rel.slice(prefix.length).split('/');
    if (!name || rest.length === 0) continue;
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name)!.push({ rel, inner: rest.join('/') });
  }
  return [...byName.entries()].map(([name, files]) => ({ name, files }));
}
