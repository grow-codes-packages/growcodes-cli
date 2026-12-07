#!/usr/bin/env node
/**
 * Contract check against the published Grow Codes Platform OpenAPI document.
 *
 * Fetches the document (public, no authentication) and fails when a route the
 * CLI calls (contract/platform-routes.json) is not served by the Platform.
 * A network outage, timeout or non-JSON answer is not a contract failure: the
 * script prints a clear warning and exits 0, unless --strict is given.
 *
 * Usage: node scripts/check-openapi.mjs [--url <openapi.json>] [--file <local copy>] [--strict]
 * Env:   GROWCODES_OPENAPI_URL overrides the URL.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contract = JSON.parse(
  fs.readFileSync(path.join(root, 'contract', 'platform-routes.json'), 'utf8'),
);

/**
 * Reads a `--name value` argument.
 *
 * @param {string} name - Flag name.
 * @returns {string | undefined} Value.
 */
function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const strict = process.argv.includes('--strict');
const url = arg('url') ?? process.env.GROWCODES_OPENAPI_URL ?? contract.openapi;
const file = arg('file');
const github = process.env.GITHUB_ACTIONS === 'true';

/**
 * Reports that the document could not be read and exits (0 unless --strict).
 *
 * @param {string} why - Reason.
 */
function unreachable(why) {
  const message = `Platform OpenAPI document not available (${why}); the route contract was NOT checked against ${url}. This is not a CLI failure: re-run the job when the Platform API is reachable.`;
  process.stdout.write(
    github
      ? `::warning title=OpenAPI contract skipped::${message}\n`
      : `check-openapi: WARNING: ${message}\n`,
  );
  process.exit(strict ? 1 : 0);
}

let doc;
if (file) {
  doc = JSON.parse(fs.readFileSync(file, 'utf8'));
} else {
  let response;
  try {
    response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    unreachable(
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error),
    );
  }
  if (!response.ok) unreachable(`HTTP ${response.status}`);
  try {
    doc = await response.json();
  } catch {
    unreachable('the answer is not JSON');
  }
}
if (!doc || typeof doc.paths !== 'object')
  unreachable('no "paths" object in the document');

const missing = [];
for (const route of contract.routes) {
  const full = `${contract.basePath}${route.path}`;
  const item = doc.paths[full];
  if (!item || !item[route.method.toLowerCase()])
    missing.push(`${route.method} ${full}`);
}

const title =
  `${doc.info?.title ?? 'OpenAPI'} ${doc.info?.version ?? ''}`.trim();
if (missing.length > 0) {
  const message = `${missing.length} route(s) the CLI calls are not in ${title} (${file ?? url}):\n${missing.map((m) => `  - ${m}`).join('\n')}`;
  process.stderr.write(
    github
      ? `::error title=OpenAPI contract::${missing.join(', ')}\n${message}\n`
      : `check-openapi: ${message}\n`,
  );
  process.exit(1);
}
process.stdout.write(
  `check-openapi: all ${contract.routes.length} CLI routes are served by ${title} (${file ?? url})\n`,
);
