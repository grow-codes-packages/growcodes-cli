#!/usr/bin/env node
/**
 * Renders the Homebrew formula and Scoop manifest for a release from the
 * templates in packaging/, using the tarball's SHA-256 from SHA256SUMS.
 * Usage: node scripts/render-packaging.mjs <releaseDir> <version> <downloadBase>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [releaseDir, version, base] = process.argv.slice(2);
if (
  !releaseDir ||
  !/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version ?? '') ||
  !/^https:\/\//.test(base ?? '')
) {
  process.stderr.write(
    'usage: render-packaging.mjs <releaseDir> <version> <https downloadBase>\n',
  );
  process.exit(2);
}
const file = `grow-codes-cli-${version}.tgz`;
const sums = fs.readFileSync(path.join(releaseDir, 'SHA256SUMS'), 'utf8');
const line = sums
  .split('\n')
  .find((l) => l.trim().endsWith(` ${file}`) || l.trim().endsWith(`*${file}`));
if (!line) {
  process.stderr.write(`${file} is not in SHA256SUMS\n`);
  process.exit(1);
}
const values = {
  VERSION: version,
  SHA256: line.split(/\s+/)[0],
  DOWNLOAD_BASE: base.replace(/\/+$/, ''),
  TARBALL_URL: `${base.replace(/\/+$/, '')}/${version}/${file}`,
};
const outDir = path.join(releaseDir, 'packaging');
fs.mkdirSync(outDir, { recursive: true });
for (const [template, out] of [
  ['homebrew/growcodes.rb.tmpl', 'growcodes.rb'],
  ['scoop/growcodes.json.tmpl', 'growcodes.json'],
]) {
  const text = fs
    .readFileSync(path.join(root, 'packaging', template), 'utf8')
    .replace(/\{\{(\w+)\}\}/g, (_m, key) => values[key] ?? _m);
  fs.writeFileSync(path.join(outDir, out), text);
  process.stdout.write(`rendered ${path.join(outDir, out)}\n`);
}
