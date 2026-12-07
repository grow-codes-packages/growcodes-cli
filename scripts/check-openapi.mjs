#!/usr/bin/env node
/**
 * Contract check against the published Grow Codes Platform OpenAPI document.
 *
 * Fetches the document (public, no authentication) and fails when a route the
 * CLI calls (contract/platform-routes.json) is not served by the Platform.
 * A network outage, timeout or non-JSON answer is not a contract failure: the
 * script prints a clear warning and exits 0, unless --strict is given.
 *
 * Routes listed in `pendingRoutes` too are new Platform routes that the
 * checked environment may not serve yet: when missing they are reported as a
 * warning (exit 0); once served, the script asks for them to be removed from
 * `pendingRoutes`. Every pending route must also be in `routes`.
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

/**
 * Route key `METHOD /full/path`.
 *
 * @param {{ method: string, path: string }} route - Route.
 * @returns {string} Key.
 */
function routeKey(route) {
  return `${route.method.toUpperCase()} ${contract.basePath}${route.path}`;
}

const routeKeys = new Set(contract.routes.map(routeKey));
const pendingKeys = new Set((contract.pendingRoutes ?? []).map(routeKey));
const notListed = [...pendingKeys].filter((key) => !routeKeys.has(key));
if (notListed.length > 0) {
  process.stderr.write(
    `check-openapi: pendingRoutes must also be listed in routes: ${notListed.join(', ')}\n`,
  );
  process.exit(1);
}

const missing = [];
const pendingMissing = [];
const pendingServed = [];
for (const route of contract.routes) {
  const key = routeKey(route);
  const item = doc.paths[`${contract.basePath}${route.path}`];
  const served = Boolean(item && item[route.method.toLowerCase()]);
  if (pendingKeys.has(key)) (served ? pendingServed : pendingMissing).push(key);
  else if (!served) missing.push(key);
}

const title =
  `${doc.info?.title ?? 'OpenAPI'} ${doc.info?.version ?? ''}`.trim();
const where = file ?? url;
if (pendingMissing.length > 0) {
  const message = `${pendingMissing.length} pending route(s) are not in ${title} (${where}) yet; the Platform has not shipped them to this environment. The CLI commands that call them fail there until it does: ${pendingMissing.join(', ')}`;
  process.stdout.write(
    github
      ? `::warning title=OpenAPI contract (pending routes)::${message}\n`
      : `check-openapi: WARNING: ${message}\n`,
  );
}
if (pendingServed.length > 0) {
  const message = `${pendingServed.length} pending route(s) are now served by ${title}; remove them from pendingRoutes in contract/platform-routes.json: ${pendingServed.join(', ')}`;
  process.stdout.write(
    github
      ? `::notice title=OpenAPI contract::${message}\n`
      : `check-openapi: NOTE: ${message}\n`,
  );
}
if (missing.length > 0) {
  const message = `${missing.length} route(s) the CLI calls are not in ${title} (${where}):\n${missing.map((m) => `  - ${m}`).join('\n')}`;
  process.stderr.write(
    github
      ? `::error title=OpenAPI contract::${missing.join(', ')}\n${message}\n`
      : `check-openapi: ${message}\n`,
  );
  process.exit(1);
}
const checked = contract.routes.length - pendingMissing.length;
process.stdout.write(
  `check-openapi: ${checked} of ${contract.routes.length} CLI routes are served by ${title} (${where})${pendingMissing.length ? `; ${pendingMissing.length} pending` : ''}\n`,
);
