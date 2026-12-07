#!/usr/bin/env node
/**
 * Post-install smoke test: runs the installed (or local) `growcodes` binary
 * offline and checks version, help, usage errors, JSON errors, and that
 * `connect --dry-run` resolves this OS's harness paths. No network, no login.
 * Usage: node scripts/smoke.mjs [path-to-growcodes]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const explicit = process.argv[2];
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'growcodes-smoke-'));
const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  APPDATA: path.join(home, 'AppData', 'Roaming'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
  GROWCODES_TOKEN_STORE: 'file',
  GROWCODES_NO_BROWSER: '1',
};
delete env.GROWCODES_TOKEN;
delete env.CODEX_HOME;
delete env.CLAUDE_CONFIG_DIR;

/**
 * Runs the CLI.
 *
 * @param {string[]} args - Arguments.
 */
function run(args) {
  const [cmd, pre] = explicit
    ? [explicit, []]
    : [process.execPath, [path.join(root, 'bin', 'growcodes.js')]];
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
  const result = spawnSync(cmd, [...pre, ...args], {
    env,
    encoding: 'utf8',
    shell,
    cwd: home,
  });
  return {
    code: result.status,
    out: result.stdout ?? '',
    err: result.stderr ?? '',
  };
}

/**
 * Asserts a condition.
 *
 * @param {boolean} ok - Condition.
 * @param {string} what - Description.
 * @param {unknown} detail - Shown on failure.
 */
function check(ok, what, detail) {
  if (!ok) {
    process.stderr.write(
      `smoke FAIL: ${what}\n${typeof detail === 'string' ? detail : JSON.stringify(detail, null, 2)}\n`,
    );
    process.exit(1);
  }
  process.stdout.write(`smoke ok: ${what}\n`);
}

const version = run(['--version']);
check(
  version.code === 0 && /^\d+\.\d+\.\d+\r?\n$/.test(version.out),
  '--version',
  version,
);
const help = run(['--help']);
check(help.code === 0 && help.out.includes('connect claude'), '--help', help);
const unknown = run(['nope', '--json']);
check(
  unknown.code === 2 &&
    JSON.parse(unknown.err).error.code === 'invalid_argument',
  'unknown command exits 2 with JSON error',
  unknown,
);
const noLogin = run(['projects']);
check(noLogin.code === 3, 'not logged in exits 3', noLogin);
for (const harness of ['claude', 'codex', 'antigravity']) {
  const r = run(['connect', harness, '--dry-run', '--force', '--json']);
  check(r.code === 0, `connect ${harness} --dry-run`, r);
  const report = JSON.parse(r.out);
  check(
    report.dryRun === true && report.actions.length > 0,
    `connect ${harness} plans actions`,
    report,
  );
  check(
    !fs.existsSync(path.join(home, '.codex', 'config.toml')),
    `connect ${harness} --dry-run wrote nothing`,
    report,
  );
}
const setupArgs = [
  'setup',
  '--client',
  'codex',
  '--api-url',
  'https://api.grow.codes',
  '--mcp-url',
  'https://mcp.grow.codes/mcp',
];
const plan = run([...setupArgs, '--dry-run', '--json']);
check(plan.code === 0, 'setup --dry-run', plan);
check(
  JSON.parse(plan.out).status === 'planned' &&
    !fs.existsSync(path.join(home, '.codex')),
  'setup --dry-run plans and writes nothing',
  plan,
);
const unconfirmed = run([...setupArgs, '--json']);
check(
  unconfirmed.code === 2 &&
    JSON.parse(unconfirmed.err).error.code === 'confirmation_required' &&
    !fs.existsSync(path.join(home, '.codex')),
  'setup without --yes and without a terminal exits 2 and writes nothing',
  unconfirmed,
);
const codex = run(['connect', 'codex', '--no-skills', '--json']);
check(
  codex.code === 0 &&
    fs
      .readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')
      .includes('[mcp_servers.grow]'),
  'connect codex writes config.toml',
  codex,
);
process.stdout.write('smoke: all checks passed\n');
