/**
 * End-to-end check of the stdio proxy bridge with the real MCP SDK: an MCP
 * client talks over an in-memory pair to the bridge, which forwards over
 * streamable HTTP to a local MCP server that requires the bearer token.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  authorizedFetch,
  bridgeTransports,
  type MessageTransport,
} from '../src/mcp-proxy.js';

let server: http.Server;
let url: string;
const seenAuth: string[] = [];
const clientNames: string[] = [];

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    seenAuth.push(String(req.headers.authorization));
    if (req.headers.authorization !== 'Bearer grow_hat_GOOD') {
      res
        .writeHead(401, { 'www-authenticate': 'Bearer resource_metadata="x"' })
        .end();
      return;
    }
    const mcp = new McpServer({ name: 'grow-test', version: '1.0.0' });
    mcp.registerTool('grow_whoami', { description: 'who' }, async () => ({
      content: [{ type: 'text', text: 'user-1' }],
    }));
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => void transport.close());
    await mcp.connect(transport);
    let body: unknown;
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const message = body as {
        method?: string;
        params?: { clientInfo?: { name?: string } };
      };
      if (message.method === 'initialize')
        clientNames.push(String(message.params?.clientInfo?.name));
    }
    await transport.handleRequest(req, res, body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});

afterAll(
  () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
);

describe('growcodes mcp bridge', () => {
  it('proxies initialize, tools/list and tools/call with the stored token (refreshed after 401)', async () => {
    const [clientSide, proxySide] = InMemoryTransport.createLinkedPair();
    let token = 'grow_hat_EXPIRED';
    const remote = new StreamableHTTPClientTransport(new URL(url), {
      fetch: authorizedFetch(
        {
          getToken: async () => token,
          refreshAfterUnauthorized: async () => {
            token = 'grow_hat_GOOD';
            return token;
          },
        },
        fetch,
      ),
    });
    const bridged = bridgeTransports(
      proxySide as unknown as MessageTransport,
      remote as unknown as MessageTransport,
      () => undefined,
    );
    const client = new Client({ name: 'claude-code', version: '2.0.0' });
    await client.connect(clientSide);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(['grow_whoami']);
    const result = await client.callTool({
      name: 'grow_whoami',
      arguments: {},
    });
    expect(result.content).toEqual([{ type: 'text', text: 'user-1' }]);
    expect(seenAuth[0]).toBe('Bearer grow_hat_EXPIRED');
    expect(seenAuth.slice(1).every((a) => a === 'Bearer grow_hat_GOOD')).toBe(
      true,
    );
    expect(clientNames).toContain('claude-code');
    await client.close();
    await bridged;
  });
});
