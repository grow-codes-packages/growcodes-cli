import { describe, expect, it } from 'vitest';
import {
  authorizedFetch,
  bridgeTransports,
  errorReply,
  normalizeMcpUrl,
  type JsonRpcMessage,
  type MessageTransport,
} from '../src/mcp-proxy.js';
import { redactSecrets, redactValue } from '../src/redact.js';

/** In-memory transport recording sent messages. */
function fakeTransport(opts: { failSend?: Error } = {}): MessageTransport & {
  sent: JsonRpcMessage[];
  started: boolean;
  closed: boolean;
} {
  const t = {
    sent: [] as JsonRpcMessage[],
    started: false,
    closed: false,
    onmessage: undefined as MessageTransport['onmessage'],
    onclose: undefined as MessageTransport['onclose'],
    onerror: undefined as MessageTransport['onerror'],
    async start() {
      t.started = true;
    },
    async send(message: JsonRpcMessage) {
      if (opts.failSend) throw opts.failSend;
      t.sent.push(message);
    },
    async close() {
      if (t.closed) return;
      t.closed = true;
      t.onclose?.();
    },
  };
  return t;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('bridgeTransports', () => {
  it('forwards both ways and closes both sides', async () => {
    const local = fakeTransport();
    const remote = fakeTransport();
    const done = bridgeTransports(local, remote, () => undefined);
    await tick();
    expect(local.started && remote.started).toBe(true);
    const init = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'claude-ai' } },
    };
    local.onmessage?.(init);
    remote.onmessage?.({ jsonrpc: '2.0', id: 1, result: {} });
    await tick();
    expect(remote.sent).toEqual([init]);
    expect(local.sent).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }]);
    await local.close();
    await done;
    expect(remote.closed).toBe(true);
  });

  it('answers a failed request with a JSON-RPC error and logs without secrets', async () => {
    const local = fakeTransport();
    const remote = fakeTransport({
      failSend: new Error('HTTP 401 Unauthorized Bearer grow_hat_SECRET'),
    });
    const logs: string[] = [];
    const done = bridgeTransports(local, remote, (l) => logs.push(l));
    await tick();
    local.onmessage?.({ jsonrpc: '2.0', id: 7, method: 'tools/call' });
    local.onmessage?.({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await tick();
    expect(local.sent).toEqual([
      {
        jsonrpc: '2.0',
        id: 7,
        error: {
          code: -32000,
          message: 'Grow login expired or missing. Run `growcodes login`.',
        },
      },
    ]);
    expect(logs.join('\n')).not.toContain('SECRET');
    await remote.close();
    await done;
  });

  it('shuts down when start fails', async () => {
    const local = fakeTransport();
    const remote = fakeTransport();
    remote.start = async () => {
      throw new Error('boom');
    };
    const logs: string[] = [];
    await bridgeTransports(local, remote, (l) => logs.push(l));
    expect(local.closed).toBe(true);
    expect(logs[0]).toContain('boom');
  });
});

describe('errorReply', () => {
  it('only answers requests', () => {
    expect(
      errorReply({ jsonrpc: '2.0', method: 'x' }, new Error('e')),
    ).toBeNull();
    expect(
      errorReply({ jsonrpc: '2.0', id: 1, result: {} }, new Error('e')),
    ).toBeNull();
    expect(
      errorReply({ jsonrpc: '2.0', id: 'a', method: 'm' }, 'network down'),
    ).toMatchObject({
      id: 'a',
      error: { message: 'Grow MCP request failed: network down' },
    });
  });
});

describe('authorizedFetch', () => {
  it('adds the bearer and refreshes once after a 401', async () => {
    const seen: string[] = [];
    const base = (async (_url: string | URL | Request, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      seen.push(auth);
      return new Response(null, { status: auth.endsWith('NEW') ? 200 : 401 });
    }) as typeof fetch;
    const f = authorizedFetch(
      {
        getToken: async () => 'grow_hat_OLD',
        refreshAfterUnauthorized: async () => 'grow_hat_NEW',
      },
      base,
    );
    const response = await f('https://mcp/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(200);
    expect(seen).toEqual(['Bearer grow_hat_OLD', 'Bearer grow_hat_NEW']);
  });

  it('returns the 401 when no refresh is possible', async () => {
    const base = (async () =>
      new Response(null, { status: 401 })) as typeof fetch;
    const f = authorizedFetch(
      { getToken: async () => 't', refreshAfterUnauthorized: async () => null },
      base,
    );
    expect((await f('https://mcp/mcp')).status).toBe(401);
  });
});

describe('normalizeMcpUrl', () => {
  it('requires https except on localhost', () => {
    expect(normalizeMcpUrl('https://mcp.grow.codes/mcp')).toBe(
      'https://mcp.grow.codes/mcp',
    );
    expect(normalizeMcpUrl('http://localhost:4100/mcp')).toBe(
      'http://localhost:4100/mcp',
    );
    expect(() => normalizeMcpUrl('http://mcp.grow.codes/mcp')).toThrow();
    expect(() => normalizeMcpUrl('https://u:p@mcp.grow.codes/mcp')).toThrow();
    expect(() => normalizeMcpUrl('nope')).toThrow(/Invalid MCP URL/);
  });
});

describe('redaction', () => {
  it('redacts every token form', () => {
    expect(
      redactSecrets(
        'a grow_hat_abc.def b grow_hrt_x c grow_hpt_y d grow_upk_z',
      ),
    ).toBe(
      'a grow_hat_[redacted] b grow_hrt_[redacted] c grow_hpt_[redacted] d grow_upk_[redacted]',
    );
    expect(redactSecrets('Authorization: Bearer abc.def')).toBe(
      'Authorization: Bearer [redacted]',
    );
    expect(redactSecrets('Bearer grow_hat_X')).toBe('Bearer [redacted]');
  });

  it('redacts secret-named fields deeply', () => {
    expect(
      redactValue({
        access_token: 'x',
        nested: [{ refreshToken: 'y', note: 'grow_hpt_q' }],
        count: 1,
      }),
    ).toEqual({
      access_token: '[redacted]',
      nested: [{ refreshToken: '[redacted]', note: 'grow_hpt_[redacted]' }],
      count: 1,
    });
  });
});
