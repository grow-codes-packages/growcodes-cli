/**
 * Test doubles: an in-memory runtime with a fake fetch router, a fake
 * subprocess runner and temp home/config directories.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { CommandRunner, RunResult, Runtime } from '../src/runtime.js';

/**
 * Every Platform API request (method + pathname) made through a fake runtime
 * in this test file; `test/setup-routes.ts` checks them against
 * `contract/platform-routes.json` after the file's tests.
 */
export const platformApiCalls: Array<{ method: string; pathname: string }> = [];

/**
 * Route guard switch. Tests of the generic HTTP client (which call made-up
 * paths on purpose) turn it off for their file.
 */
export const routeGuard = { enabled: true };

/** One recorded HTTP request. */
export interface SeenRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: string | null;
}

/** Route handler: returns a Response, or undefined to fall through. */
export type Route = (
  req: SeenRequest,
) => Response | Promise<Response> | undefined;

/** One recorded subprocess call. */
export interface SeenRun {
  command: string;
  args: string[];
  input?: string;
}

/** Options of {@link makeRuntime}. */
export interface FakeOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  stdin?: string | Buffer;
  stdinIsTTY?: boolean;
  stdoutIsTTY?: boolean;
  routes?: Route[];
  run?: (call: SeenRun) => RunResult | undefined;
  which?: Record<string, string | null>;
  packageRoot?: string;
}

/** Fake runtime plus inspection helpers. */
export interface FakeRuntime {
  rt: Runtime;
  home: string;
  configDir: string;
  requests: SeenRequest[];
  runs: SeenRun[];
  stdout(): string;
  stderr(): string;
  routes: Route[];
  clock: { now: number };
}

/**
 * JSON response helper.
 *
 * @param body - JSON body.
 * @param status - HTTP status.
 * @param headers - Extra headers.
 */
export function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/**
 * Creates a temp directory.
 *
 * @param prefix - Name prefix.
 */
export function tempDir(prefix = 'growcodes-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Route matching method + path suffix (under the API origin).
 *
 * @param method - HTTP method.
 * @param pathname - Exact pathname or RegExp.
 * @param respond - Response factory.
 */
export function route(
  method: string,
  pathname: string | RegExp,
  respond: (req: SeenRequest) => Response | Promise<Response>,
): Route {
  return (req) => {
    if (req.method !== method) return undefined;
    const ok =
      typeof pathname === 'string'
        ? req.url.pathname === pathname
        : pathname.test(req.url.pathname);
    return ok ? respond(req) : undefined;
  };
}

/**
 * Builds a fake runtime.
 *
 * @param options - Options.
 */
export function makeRuntime(options: FakeOptions = {}): FakeRuntime {
  const home = tempDir();
  const configDir = path.join(home, 'cfg');
  let out = '';
  let err = '';
  const requests: SeenRequest[] = [];
  const runs: SeenRun[] = [];
  const routes = [...(options.routes ?? [])];
  const clock = { now: Date.parse('2026-12-07T12:00:00Z') };
  const fetchImpl = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url,
    );
    const req: SeenRequest = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url,
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : null,
    };
    requests.push(req);
    if (url.pathname.startsWith('/api/v1/platform/'))
      platformApiCalls.push({ method: req.method, pathname: url.pathname });
    for (const r of routes) {
      const response = await r(req);
      if (response) return response;
    }
    return json(
      {
        code: 'platform_api_not_found',
        message: `no route ${req.method} ${url.pathname}`,
      },
      404,
    );
  }) as typeof fetch;
  const runner: CommandRunner = {
    async run(command, args, opts = {}) {
      const call: SeenRun = { command, args: [...args], input: opts.input };
      runs.push(call);
      return (
        options.run?.(call) ?? { status: 1, stdout: '', stderr: 'not faked' }
      );
    },
    async which(command) {
      return options.which?.[command] ?? null;
    },
  };
  const stdinData = options.stdin ?? '';
  const rt: Runtime = {
    platform: options.platform ?? 'linux',
    env: { [`GROWCODES_CONFIG_DIR`]: configDir, ...(options.env ?? {}) },
    homedir: home,
    io: {
      stdout: { write: (t: string) => (out += t) },
      stderr: { write: (t: string) => (err += t) },
      stdin: Readable.from(stdinData === '' ? [] : [Buffer.from(stdinData)]),
      stdinIsTTY: options.stdinIsTTY ?? false,
      stdoutIsTTY: options.stdoutIsTTY ?? false,
    },
    runner,
    fetch: fetchImpl,
    cwd: home,
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms;
    },
    openUrl: async () => false,
    execPath: '/usr/bin/node',
    scriptPath: '/opt/growcodes/bin/growcodes.js',
    packageRoot: options.packageRoot ?? path.join(home, 'pkg'),
  };
  return {
    rt,
    home,
    configDir,
    requests,
    runs,
    stdout: () => out,
    stderr: () => err,
    routes,
    clock,
  };
}

/** API origin used by tests. */
export const API = 'https://api.test.grow.codes';

/** Platform API path prefix. */
export const BASE = '/api/v1/platform';
