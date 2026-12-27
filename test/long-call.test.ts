/**
 * Long calls against a real slow server on localhost. A plain request that is
 * silent for `SILENCE_MS` is ended with HTTP 524, as Cloudflare does after
 * about two minutes; the MCP endpoint (the real SDK) sends signs of life.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { main } from '../src/main.js';
import { makeRuntime } from './helpers.js';

const P = '11111111-1111-4111-8111-111111111111';
const SILENCE_MS = 300;
const WORK_MS = 900;

/** What the slow server does and what it saw. */
let mode: 'work' | 'drop' | 'mcp-down' | 'refuse' | 'gone';
let seen: string[];
let toolArgs: unknown[];
let toolText: string[];
let server: http.Server;
let origin: string;

/** Answers `text` after the work, without a byte before. */
function slowApi(req: http.IncomingMessage, res: http.ServerResponse): void {
  req.resume();
  const proxy = setTimeout(() => {
    clearTimeout(work);
    res
      .writeHead(524, { 'content-type': 'text/html' })
      .end('<html><title>524: A timeout occurred</title></html>');
  }, SILENCE_MS);
  const work = setTimeout(
    () => {
      clearTimeout(proxy);
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end('{"ok":true,"result":"plain","exitCode":0,"stdout":"plain"}');
    },
    mode === 'work' || mode === 'gone' ? WORK_MS : 0,
  );
}

const sessions = new Map<string, StreamableHTTPServerTransport>();

/** The MCP endpoint: one session with the two Grow tools. */
async function mcp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  const body = text ? JSON.parse(text) : undefined;
  seen.push(`mcp ${body?.method ?? req.method}`);
  if (mode === 'mcp-down') return void res.writeHead(503).end();
  if (body?.method === 'tools/call') {
    if (mode === 'refuse') return void res.writeHead(429).end();
    if (mode === 'drop') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': keep-alive\n\n');
      setTimeout(() => res.destroy(), 50);
      return;
    }
  }
  const known = sessions.get(String(req.headers['mcp-session-id']));
  if (known) return known.handleRequest(req, res, body);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => void sessions.set(id, transport),
    keepAliveMs: 50,
  });
  const grow = new McpServer({ name: 'grow-test', version: '1.0.0' });
  for (const name of ['grow_call_node_tool', 'grow_exec'])
    grow.registerTool(
      name,
      { inputSchema: z.looseObject({}) },
      async (args) => {
        toolArgs.push(args);
        await new Promise((resolve) => setTimeout(resolve, WORK_MS));
        const answer = toolText.shift() as string;
        return {
          isError: answer.startsWith('{"error"'),
          content: [{ type: 'text', text: answer }],
        };
      },
    );
  await grow.connect(transport);
  await transport.handleRequest(req, res, body);
}

beforeEach(async () => {
  mode = 'work';
  seen = [];
  toolArgs = [];
  toolText = [];
  sessions.clear();
  server = http.createServer((req, res) => {
    if (req.url === '/mcp') return void mcp(req, res);
    seen.push(`api ${req.method} ${req.url?.split('/').pop()}`);
    slowApi(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(
  () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
);

/** Runs the CLI against the slow server with the real fetch. */
async function cli(args: string[], env: Record<string, string> = {}) {
  const f = makeRuntime({
    env: {
      GROWCODES_TOKEN: 'grow_hpt_test',
      GROWCODES_API_URL: origin,
      GROWCODES_MCP_URL: `${origin}/mcp`,
      ...env,
    },
  });
  f.rt.fetch = globalThis.fetch;
  const code = await main([...args, '-p', P, '--json'], f.rt);
  return { code, out: f.stdout(), err: f.stderr() };
}

const CALL_TOOL = ['workflow', 'call-tool', 'L1', 'setup', '--args', '{"a":1}'];
const LONG_EXEC = ['workspace', 'exec', 'npm test', '--timeout', '200'];

describe('long calls (GRO-3321)', () => {
  it('gets the real answer of a node tool that is silent for longer than a proxy waits', async () => {
    toolText = ['{"data":{"ok":true,"result":{"saved":3}},"note":"data"}'];
    const r = await cli(CALL_TOOL);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ ok: true, result: { saved: 3 } });
    expect(toolArgs).toEqual([
      { projectId: P, leaseId: 'L1', tool: 'setup', arguments: { a: 1 } },
    ]);
    // One session, ended after the call; no plain request.
    expect(seen).toEqual([
      'mcp initialize',
      'mcp notifications/initialized',
      'mcp tools/call',
      'mcp DELETE',
    ]);
  });

  it('gets the result of a long command, and keeps short ones on the plain request', async () => {
    toolText = [
      '{"data":{"exitCode":3,"stdout":"done","stderr":""},"note":"data"}',
    ];
    const long = await cli(LONG_EXEC);
    expect(long.code).toBe(3);
    expect(JSON.parse(long.out).stdout).toBe('done');
    expect(toolArgs[0]).toMatchObject({
      projectId: P,
      target: 'sandbox',
      command: 'npm test',
      timeoutSeconds: 200,
    });
    seen = [];
    await cli(['workspace', 'exec', 'true']);
    expect(seen).toEqual(['api POST exec']);
  });

  it('passes on the error of the Platform API with its trace ID', async () => {
    const traceId = 'a'.repeat(32);
    toolText = [
      JSON.stringify({
        error: {
          code: 'harness_lease_expired',
          message: 'The lease expired',
          status: 409,
          traceId,
        },
      }),
    ];
    const r = await cli(CALL_TOOL);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.err).error).toMatchObject({
      code: 'harness_lease_expired',
      traceId,
    });
  });

  it.each([
    ['the server did not get an answer itself', 'work'],
    ['the stream breaks', 'drop'],
  ] as const)(
    'says that the call may still run when %s, and does not repeat it',
    async (_case, how) => {
      mode = how;
      toolText = [
        '{"error":{"code":"platform_timeout","message":"late","status":504}}',
      ];
      const r = await cli(CALL_TOOL);
      expect(r.code).toBe(1);
      const { error } = JSON.parse(r.err);
      expect(error.code).toBe('no_answer');
      expect(error.message).toContain('may still run');
      expect(seen.filter((entry) => entry === 'mcp tools/call')).toHaveLength(
        1,
      );
      expect(seen.some((entry) => entry.startsWith('api'))).toBe(false);
    },
  );

  it.each(['mcp-down', 'refuse'] as const)(
    'uses the plain request when the stream takes no call (%s)',
    async (how) => {
      mode = how;
      const r = await cli(CALL_TOOL);
      expect(JSON.parse(r.out).result).toBe('plain');
      expect(seen.at(-1)).toMatch(/^(api POST setup|mcp DELETE)$/);
      expect(seen).toContain('api POST setup');
      expect(toolArgs).toEqual([]);
    },
  );

  it('explains the 524 of a proxy, and never sends the login to another server', async () => {
    mode = 'gone';
    // An own API without its own MCP URL.
    const r = await cli(CALL_TOOL, { GROWCODES_MCP_URL: '' });
    expect(seen).toEqual(['api POST setup']);
    const { error } = JSON.parse(r.err);
    expect(error.code).toBe('no_answer');
    expect(error.message).toContain('Check its effect before you repeat it');
    expect(error.message).not.toContain('<html>');
  });
});
