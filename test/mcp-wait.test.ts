/**
 * `growcodes mcp` when Grow goes away while an agent listens with
 * `grow_wait_for_work` (GRO-3389): real MCP SDK on both sides.
 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CliError } from '../src/errors.js';
import {
  bridgeTransports,
  sessionFetch,
  type MessageTransport,
} from '../src/mcp-proxy.js';
import {
  answeredFetch,
  isLostConnection,
  lostWaitReply,
} from '../src/mcp-wait.js';

const LISTEN = 'grow_wait_for_work';
const ANSWERS = 'grow_get_owner_answers';
let server: http.Server;
let port = 0;
/** Status every request gets, as from a proxy without a server. */
let refuse: number | null;
/** Calls the server holds open. */
let held: number;
let work: boolean;
const sessions = new Map<string, StreamableHTTPServerTransport>();

/** Opens a session with a tool that waits and one that writes. */
async function create(): Promise<StreamableHTTPServerTransport> {
  const mcp = new McpServer({ name: 'grow-test', version: '1.0.0' });
  for (const name of [LISTEN, ANSWERS, 'grow_exec'])
    mcp.registerTool(name, { description: 'waits' }, async () => {
      if (!work) {
        held += 1;
        await new Promise(() => undefined);
      }
      return { content: [{ type: 'text', text: 'work' }] };
    });
  const transport: StreamableHTTPServerTransport =
    new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => void sessions.set(id, transport),
    });
  await mcp.connect(transport);
  return transport;
}

/** Starts the server, on the same port after a restart. */
async function up(): Promise<void> {
  server = http.createServer(async (req, res) => {
    const id = req.headers['mcp-session-id'];
    const known = sessions.get(String(id));
    if (refuse || (id && !known)) {
      res.writeHead(refuse ?? 404).end('<html>');
      return;
    }
    await (known ?? (await create())).handleRequest(req, res);
  });
  await new Promise<void>((resolve) =>
    server.listen(port, '127.0.0.1', resolve),
  );
  port = (server.address() as AddressInfo).port;
}

/** Ends the server with all its connections and sessions. */
async function down(): Promise<void> {
  sessions.clear();
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeAllConnections();
  await closed;
}

beforeEach(async () => {
  refuse = null;
  held = 0;
  work = false;
  port = 0;
  await up();
});
afterEach(down);

/** Connects an MCP client through the bridge, as `growcodes mcp` does. */
async function connect(lostWaitPauseMs = 10) {
  const [clientSide, proxySide] = InMemoryTransport.createLinkedPair();
  const remote: MessageTransport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${port}/mcp`),
    {
      fetch: answeredFetch(
        sessionFetch(fetch, () =>
          remote.send({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        ),
      ),
    },
  ) as unknown as MessageTransport;
  const bridged = bridgeTransports(
    proxySide as unknown as MessageTransport,
    remote,
    () => undefined,
    { lostWaitPauseMs },
  );
  const client = new Client({ name: 'codex', version: '1.0.0' });
  await client.connect(clientSide);
  return {
    call: async (name = LISTEN) => {
      const result = await client.callTool({ name, arguments: {} });
      expect(result.isError).toBeFalsy();
      return (result.content as Array<{ text: string }>)
        .map((block) => block.text)
        .join('\n');
    },
    end: async () => {
      await client.close();
      await bridged;
    },
  };
}

describe('a lost wait', () => {
  it('is answered with "call it again" when the server stops, also while it is away, and gets work after it', async () => {
    const { call, end } = await connect();
    const waiting = call();
    await vi.waitFor(() => expect(held).toBe(1));
    await down();
    const cut = await waiting;
    expect(cut).toContain('Call grow_wait_for_work again');
    expect(JSON.parse(cut.split('\n')[0]).data).toEqual({
      leases: [],
      timedOut: true,
      connected: false,
    });
    expect(await call()).toContain('Call grow_wait_for_work again');
    refuse = 502;
    await up();
    expect(await call()).toContain('Call grow_wait_for_work again');
    refuse = null;
    work = true;
    expect(await call()).toBe('work');
    await end();
  });

  it('for an answer of the owner says that it is no answer, and gets it after the restart', async () => {
    const { call, end } = await connect();
    const waiting = call(ANSWERS);
    await vi.waitFor(() => expect(held).toBe(1));
    await down();
    const cut = await waiting;
    // Without a count, so nobody takes it for "nothing is open".
    expect(JSON.parse(cut.split('\n')[0]).data).toEqual({
      timedOut: true,
      connected: false,
    });
    expect(cut).toContain('This is not an answer');
    expect(cut).toContain('Call grow_get_owner_answers again');
    expect(await call(ANSWERS)).toBe(cut);
    work = true;
    await up();
    expect(await call(ANSWERS)).toBe('work');
    await end();
  });

  it('pauses while the server is away, so an agent does not call without end', async () => {
    const { call, end } = await connect(300);
    await down();
    const before = Date.now();
    await call();
    expect(Date.now() - before).toBeGreaterThanOrEqual(290);
    await end();
    await up();
  });

  it('a refusal stays an error', async () => {
    const { call, end } = await connect();
    for (refuse of [401, 403])
      await expect(call()).rejects.toThrow('Grow MCP request failed');
    await end();
  });

  it('any other call says that it may still run', async () => {
    const { call, end } = await connect();
    const running = expect(call('grow_exec')).rejects.toThrow(
      'The call may still run there',
    );
    await vi.waitFor(() => expect(held).toBe(1));
    await down();
    await running;
    await end();
    await up();
  });
});

it('answers only a wait, and only for a connection that is lost', () => {
  const wait = { id: 1, method: 'tools/call', params: { name: LISTEN } };
  expect(lostWaitReply(wait)).toMatchObject({ jsonrpc: '2.0', id: 1 });
  for (const name of ['grow_exec', 'grow_ask_owner'])
    expect(lostWaitReply({ ...wait, params: { name } })).toBeNull();
  expect(lostWaitReply({ id: 1, method: 'tools/list' })).toBeNull();
  for (const code of [404, 429, 502, 503])
    expect(isLostConnection(Object.assign(new Error(), { code }))).toBe(true);
  for (const code of [-1, 400, 401, 403])
    expect(isLostConnection(Object.assign(new Error(), { code }))).toBe(false);
  expect(isLostConnection(new TypeError('fetch failed'))).toBe(true);
  expect(isLostConnection(new CliError('m', 'network_error', 1))).toBe(true);
  expect(isLostConnection(new CliError('m', 'x', 3))).toBe(false);
});
