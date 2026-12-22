#!/usr/bin/env node
/**
 * Verifies the generated Grow Codes skills pack in ./skills before it is
 * packed: every file listed in skills/manifest.json must exist and match its
 * sha256, and nothing else may sit in the generated layouts. The npm package
 * ships these files as they are (see "files" in package.json), and
 * `growcodes connect` checks the same checksums again before installing them.
 * Usage: node scripts/verify-skills.mjs [--pack <dir>]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const i = process.argv.indexOf('--pack');
const pack =
  i > 0 && process.argv[i + 1]
    ? path.resolve(process.argv[i + 1])
    : path.join(root, 'skills');
const manifestFile = path.join(pack, 'manifest.json');

if (!fs.existsSync(manifestFile)) {
  process.stderr.write(
    `verify-skills: no skills pack manifest at ${manifestFile}\n`,
  );
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
const listed = new Set(Object.keys(manifest.sha256 ?? {}));
const problems = [];
for (const [rel, sha] of Object.entries(manifest.sha256 ?? {})) {
  if (rel.split('/').includes('..') || path.isAbsolute(rel)) {
    problems.push(`unsafe path ${rel}`);
    continue;
  }
  const file = path.join(pack, ...rel.split('/'));
  if (!fs.existsSync(file)) {
    problems.push(`missing ${rel}`);
    continue;
  }
  const actual = crypto
    .createHash('sha256')
    .update(fs.readFileSync(file))
    .digest('hex');
  if (actual !== sha) problems.push(`checksum mismatch ${rel}`);
}
for (const dir of ['claude', 'codex', 'antigravity', 'agentskills']) {
  const base = path.join(pack, dir);
  if (!fs.existsSync(base)) continue;
  for (const entry of fs.readdirSync(base, { recursive: true }).map(String)) {
    const rel = `${dir}/${entry.split(path.sep).join('/')}`;
    if (fs.statSync(path.join(base, entry)).isFile() && !listed.has(rel))
      problems.push(`not in manifest ${rel}`);
  }
}
if (listed.size === 0) problems.push('manifest lists no files');
if (problems.length > 0) {
  process.stderr.write(
    `verify-skills: the skills pack is not consistent (run npm run skills:build):\n${problems.map((p) => `  - ${p}`).join('\n')}\n`,
  );
  process.exit(1);
}
process.stdout.write(
  `verify-skills: ${listed.size} files of skills pack v${manifest.version} verified\n`,
);
