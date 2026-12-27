import { EventEmitter } from 'node:events';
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

describe('bridgeTransports ends with its harness (GRO-3306)', () => {
  /** Starts a bridge with watched streams. */
  async function start(extra: { drainMs?: number; terminateMs?: number } = {}) {
    const local = fakeTransport();
    const remote = fakeTransport();
    const input = new EventEmitter();
    const output = new EventEmitter();
    let interrupt = (): void => undefined;
    let subscribed = true;
    let ended = false;
    const done = bridgeTransports(local, remote, () => undefined, {
      input,
      output,
      onInterrupt: (handler) => {
        interrupt = handler;
        return () => (subscribed = false);
      },
      ...extra,
    }).then(() => {
      ended = true;
    });
    await tick();
    return {
      local,
      remote,
      input,
      output,
      done,
      interrupt: () => interrupt(),
      isEnded: () => ended,
      isSubscribed: () => subscribed,
    };
  }

  it('stops when stdin ends and nothing is running', async () => {
    const b = await start();
    b.input.emit('end');
    await b.done;
    expect(b.local.closed && b.remote.closed).toBe(true);
    expect(b.isSubscribed()).toBe(false);
  });

  it('stops when stdin closes without an end', async () => {
    const b = await start();
    b.input.emit('close');
    await b.done;
    expect(b.remote.closed).toBe(true);
  });

  it('delivers the answer of a running request first', async () => {
    const b = await start();
    b.local.onmessage?.({ jsonrpc: '2.0', id: 1, method: 'tools/call' });
    b.input.emit('end');
    await tick();
    expect(b.isEnded()).toBe(false);
    b.remote.onmessage?.({ jsonrpc: '2.0', id: 1, result: {} });
    await b.done;
    expect(b.local.sent).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }]);
  });

  it('does not wait longer than the limit for a running request', async () => {
    const b = await start({ drainMs: 30 });
    b.local.onmessage?.({ jsonrpc: '2.0', id: 1, method: 'tools/call' });
    b.input.emit('end');
    await b.done;
    expect(b.local.sent).toEqual([]);
    expect(b.remote.closed).toBe(true);
  });

  it('does not wait for a cancelled request', async () => {
    const b = await start();
    b.local.onmessage?.({ jsonrpc: '2.0', id: 1, method: 'tools/call' });
    b.local.onmessage?.({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 1 },
    });
    b.input.emit('end');
    await b.done;
    expect(b.remote.closed).toBe(true);
  });

  it('stops at once when stdout is broken or on Ctrl+C', async () => {
    for (const stop of ['output', 'interrupt'] as const) {
      const b = await start();
      b.local.onmessage?.({ jsonrpc: '2.0', id: 1, method: 'tools/call' });
      if (stop === 'output') b.output.emit('error', new Error('EPIPE'));
      else b.interrupt();
      await b.done;
      expect(b.remote.closed).toBe(true);
    }
  });

  it('keeps running while stdin is open', async () => {
    const b = await start();
    b.local.onmessage?.({ jsonrpc: '2.0', id: 1, method: 'ping' });
    b.remote.onmessage?.({ jsonrpc: '2.0', id: 1, result: {} });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(b.isEnded()).toBe(false);
    b.input.emit('end');
    await b.done;
  });

  it('ends the session on the server, but does not hang on it', async () => {
    const b = await start({ terminateMs: 20 });
    let calls = 0;
    b.remote.terminateSession = () => {
      calls += 1;
      return new Promise(() => undefined);
    };
    b.input.emit('end');
    await b.done;
    expect(calls).toBe(1);
    expect(b.remote.closed).toBe(true);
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
