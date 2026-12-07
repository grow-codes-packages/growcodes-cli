#!/usr/bin/env node
/**
 * Writes SHA256SUMS for release artifacts (sha256sum format, verifiable with
 * `sha256sum -c` / `shasum -a 256 -c`).
 * Usage: node scripts/checksums.mjs <dir>   (hashes every file except SHA256SUMS*)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? 'release');
const files = fs
  .readdirSync(dir)
  .filter(
    (name) =>
      !name.startsWith('SHA256SUMS') &&
      fs.statSync(path.join(dir, name)).isFile(),
  )
  .sort();
if (files.length === 0) {
  process.stderr.write(`checksums: no files in ${dir}\n`);
  process.exit(1);
}
const lines = files.map((name) => {
  const sha = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(dir, name)))
    .digest('hex');
  return `${sha}  ${name}`;
});
fs.writeFileSync(path.join(dir, 'SHA256SUMS'), `${lines.join('\n')}\n`);
process.stdout.write(`${lines.join('\n')}\n`);
