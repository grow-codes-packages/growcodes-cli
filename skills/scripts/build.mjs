#!/usr/bin/env node
/**
 * Builds the Grow Codes skills pack layouts from `skills/src`.
 *
 *   node skills/scripts/build.mjs          write claude/, codex/, antigravity/, manifest.json
 *   node skills/scripts/build.mjs --check  fail when the committed output is out of date
 *
 * @module skills/build
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  PACK_ROOT,
  diffGenerated,
  loadSource,
  renderPack,
  validateSource,
} from './lib.mjs';

/**
 * Runs the build or the drift check.
 * @param {string[]} argv - Command line arguments after the script path.
 * @returns {number} Process exit code.
 */
function main(argv) {
  const check = argv.includes('--check');
  const source = loadSource();
  const errors = validateSource(source);
  if (errors.length > 0) {
    process.stderr.write(
      `Invalid skills pack sources:\n${errors.map((e) => `  - ${e}`).join('\n')}\n`,
    );
    return 1;
  }
  const rendered = renderPack(source);
  const drift = diffGenerated(rendered);
  const outOfDate = [...drift.changed, ...drift.missing, ...drift.stale];

  if (check) {
    if (outOfDate.length === 0) {
      process.stdout.write(
        `skills pack v${source.version}: ${rendered.size} generated files up to date\n`,
      );
      return 0;
    }
    process.stderr.write(
      `skills pack output is out of date (run node skills/scripts/build.mjs):\n` +
        [
          ...drift.changed.map((p) => `  changed  ${p}`),
          ...drift.missing.map((p) => `  missing  ${p}`),
          ...drift.stale.map((p) => `  stale    ${p}`),
        ].join('\n') +
        '\n',
    );
    return 1;
  }

  for (const path of drift.stale) rmSync(join(PACK_ROOT, path));
  for (const path of [...drift.changed, ...drift.missing]) {
    const full = join(PACK_ROOT, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, rendered.get(path));
  }
  process.stdout.write(
    `skills pack v${source.version}: ${rendered.size} files, ${drift.changed.length + drift.missing.length} written, ${drift.stale.length} removed\n`,
  );
  return 0;
}

process.exitCode = main(process.argv.slice(2));
