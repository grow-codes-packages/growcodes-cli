/**
 * The bridge when the server forgets its session: real MCP SDK on both sides,
 * with sessions in memory like the Grow MCP server.
 */
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  bridgeTransports,
  sessionFetch,
  type MessageTransport,
} from '../src/mcp-proxy.js';

let server: http.Server;
let url: string;
let ran: number;
let opened: number;
let streams: number;
let refuseNew: boolean;
const sessions = new Map<string, StreamableHTTPServerTransport>();

/** Ends all sessions without telling the clients, like a restart. */
async function forget(): Promise<void> {
  const old = [...sessions.values()];
  sessions.clear();
  await Promise.all(old.map((transport) => transport.close()));
}

/** Opens a session on the server. */
async function create(): Promise<StreamableHTTPServerTransport> {
  const mcp = new McpServer({ name: 'grow-test', version: '1.0.0' });
  mcp.registerTool('count', { description: 'counts' }, async () => {
    ran += 1;
    return { content: [{ type: 'text', text: String(ran) }] };
  });
  const transport: StreamableHTTPServerTransport =
    new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        opened += 1;
        sessions.set(id, transport);
      },
      onsessionclosed: (id) => void sessions.delete(id),
    });
  await mcp.connect(transport);
  return transport;
}

beforeEach(async () => {
  ran = 0;
  opened = 0;
  streams = 0;
  refuseNew = false;
  server = http.createServer(async (req, res) => {
    const id = req.headers['mcp-session-id'];
    const known = sessions.get(String(id));
    if ((id && !known) || (!id && refuseNew)) {
      res.writeHead(id ? 404 : 429, { 'content-type': 'application/json' });
      res.end(
        '{"jsonrpc":"2.0","error":{"code":-32001,"message":"Session not found"},"id":null}',
      );
      return;
    }
    if (req.method === 'GET') streams += 1;
    await (known ?? (await create())).handleRequest(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});

afterEach(async () => {
  await forget();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** Connects an MCP client through the bridge, as `growcodes mcp` does. */
async function connect() {
  const [clientSide, proxySide] = InMemoryTransport.createLinkedPair();
  const remote: MessageTransport = new StreamableHTTPClientTransport(
    new URL(url),
    {
      fetch: sessionFetch(fetch, () =>
        remote.send({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      ),
    },
  ) as unknown as MessageTransport;
  const bridged = bridgeTransports(
    proxySide as unknown as MessageTransport,
    remote,
    () => undefined,
  );
  const client = new Client({ name: 'codex', version: '1.0.0' });
  await client.connect(clientSide);
  return {
    call: async () => {
      const result = await client.callTool({ name: 'count', arguments: {} });
      return (result.content as Array<{ text: string }>)[0]!.text;
    },
    end: async () => {
      await client.close();
      await bridged;
    },
  };
}

it('opens a new session with its event stream and repeats the call once', async () => {
  const { call, end } = await connect();
  expect(await call()).toBe('1');
  await vi.waitFor(() => expect(streams).toBe(1));
  await forget();
  expect(await call()).toBe('2');
  expect(await call()).toBe('3');
  expect(opened).toBe(2);
  await vi.waitFor(() => expect(streams).toBeGreaterThan(1));
  // The end of the bridge ends the new session on the server.
  await end();
  expect(sessions.size).toBe(0);
});

it('opens one new session for calls that run at the same time', async () => {
  const { call, end } = await connect();
  await forget();
  const results = await Promise.all([call(), call(), call(), call()]);
  expect(results.sort()).toEqual(['1', '2', '3', '4']);
  expect(opened).toBe(2);
  await end();
});

it('reports the error when no new session is given, and tries again on the next call', async () => {
  const { call, end } = await connect();
  await forget();
  refuseNew = true;
  await expect(call()).rejects.toThrow('Session not found');
  expect(ran).toBe(0);
  refuseNew = false;
  expect(await call()).toBe('1');
  await end();
});

it('does not open a session for an idle harness', async () => {
  const { end } = await connect();
  await vi.waitFor(() => expect(streams).toBe(1));
  await forget();
  await new Promise((resolve) => setTimeout(resolve, 1_500));
  expect(opened).toBe(1);
  await end();
});
