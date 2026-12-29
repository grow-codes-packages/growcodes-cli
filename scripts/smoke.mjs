#!/usr/bin/env node
/**
 * Post-install smoke test: runs the installed (or local) `growcodes` binary
 * offline and checks version, help, usage errors, JSON errors, and that
 * `connect --dry-run` resolves this OS's harness paths, and that `growcodes mcp`
 * ends when the app that started it is killed. No network, no login.
 * Usage: node scripts/smoke.mjs [path-to-growcodes]
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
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

/**
 * Polls until `probe` is true.
 *
 * @param {() => boolean} probe - Condition.
 * @param {number} ms - Limit.
 */
async function until(probe, ms) {
  const deadline = Date.now() + ms;
  while (!probe()) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

/**
 * Whether a process exists.
 *
 * @param {number} pid - Process id.
 */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** `growcodes mcp` must not outlive an app that was killed (GRO-3306). */
async function proxyEndsWithItsApp() {
  let streams = 0;
  let proxyPid = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (req.method === 'GET') {
        // The event stream stays open, as on the real server.
        streams += 1;
        res.on('close', () => (streams -= 1));
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(': open\n\n');
        return;
      }
      const message = body ? JSON.parse(body) : {};
      if (message.id === undefined) {
        res.writeHead(req.method === 'POST' ? 202 : 200).end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 'smoke',
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            serverInfo: { name: 'smoke', version: '1' },
          },
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  const [cmd, pre] = explicit
    ? [explicit, []]
    : [process.execPath, [path.join(root, 'bin', 'growcodes.js')]];
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
  // Stands in for the AI app: starts the proxy, says hello, then idles.
  const app = spawn(
    process.execPath,
    [
      '-e',
      `const [cmd, args, shell] = JSON.parse(process.argv[1]);
const c = require('node:child_process').spawn(shell ? '"' + cmd + '"' : cmd, args, { shell, stdio: ['pipe', 'pipe', 'inherit'] });
const send = (m) => c.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
c.stdout.once('data', () => { send({ method: 'notifications/initialized' }); console.log(c.pid); });
send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } });
setInterval(() => {}, 1000);`,
      JSON.stringify([cmd, [...pre, 'mcp', '--mcp-url', url], shell]),
    ],
    {
      env: { ...env, GROWCODES_TOKEN: 'smoke-not-a-real-token' },
      cwd: home,
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  app.stdout.on('data', (chunk) => (proxyPid ||= Number(String(chunk))));
  check(
    await until(() => proxyPid > 0 && streams === 1, 20_000),
    'mcp connects and keeps an event stream open',
    { proxyPid, streams },
  );
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  check(alive(proxyPid), 'mcp keeps running while its app runs', { proxyPid });
  app.kill('SIGKILL');
  const ended = await until(() => streams === 0 && !alive(proxyPid), 15_000);
  if (!ended && alive(proxyPid)) process.kill(proxyPid, 'SIGKILL');
  check(ended, 'mcp ends after its app was killed', { proxyPid, streams });
  server.closeAllConnections();
  server.close();
}

/**
 * `workflow heartbeat --loop` keeps a job alive, sends a changed progress file
 * and does not outlive the app that started it (GRO-3415).
 */
async function loopEndsWithItsApp() {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const sent = body ? JSON.parse(body) : {};
      calls.push({ url: req.url, sent });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: sent.leaseIds ?? [], lost: [] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const file = path.join(home, 'progress.json');
  const [cmd, pre] = explicit
    ? [explicit, []]
    : [process.execPath, [path.join(root, 'bin', 'growcodes.js')]];
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
  const args = ['workflow', 'heartbeat', 'L1', '--loop', '--interval', '10'];
  // Stands in for the AI app.
  const app = spawn(
    process.execPath,
    [
      '-e',
      `const [cmd, args, shell] = JSON.parse(process.argv[1]);
const c = require('node:child_process').spawn(shell ? '"' + cmd + '"' : cmd, args, { shell, stdio: ['ignore', 'inherit', 'inherit'] });
console.log('pid ' + c.pid);
setInterval(() => {}, 1000);`,
      JSON.stringify([
        cmd,
        [...pre, ...args, '--project', 'p1', '--progress-file', file],
        shell,
      ]),
    ],
    {
      env: {
        ...env,
        GROWCODES_TOKEN: 'smoke-not-a-real-token',
        GROWCODES_API_URL: `http://127.0.0.1:${server.address().port}`,
      },
      cwd: home,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let said = '';
  app.stdout.on('data', (chunk) => (said += chunk));
  app.stderr.on('data', (chunk) => (said += chunk));
  const signals = () =>
    calls.filter(({ url }) => url.endsWith('/heartbeat-batch')).length;
  check(
    await until(() => signals() >= 1, 20_000),
    'heartbeat --loop sends a life signal',
    { calls, said },
  );
  fs.writeFileSync(file, '{"message":"Smoke"}');
  check(
    await until(
      () => calls.some(({ sent }) => sent.progress?.message === 'Smoke'),
      10_000,
    ),
    'heartbeat --loop sends a changed progress file',
    { calls, said },
  );
  check(
    await until(() => signals() >= 3, 40_000),
    'heartbeat --loop goes on while its app runs',
    { calls, said },
  );
  const pid = Number(/pid (\d+)/.exec(said)?.[1]);
  app.kill('SIGKILL');
  const ended = await until(() => !alive(pid), 20_000);
  if (!ended) process.kill(pid, 'SIGKILL');
  check(ended, 'heartbeat --loop ends after its app was killed', { said });
  server.closeAllConnections();
  server.close();
}
await proxyEndsWithItsApp();
await loopEndsWithItsApp();
process.stdout.write('smoke: all checks passed\n');
