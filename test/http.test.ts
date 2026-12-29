import { describe, expect, it, vi } from 'vitest';
import {
  ApiClient,
  httpError,
  normalizeApiUrl,
  parseErrorBody,
} from '../src/http.js';
import { formatError } from '../src/output.js';
import {
  API,
  BASE,
  json,
  makeRuntime,
  route,
  routeGuard,
  type Route,
} from './helpers.js';

// This file tests the generic HTTP client with made-up paths, not CLI routes.
routeGuard.enabled = false;

/** Client with static token and optional refresh. */
function client(routes: Route[], refresh: string | null = null) {
  const f = makeRuntime({ routes });
  let refreshed = 0;
  const api = new ApiClient(API, f.rt.fetch, {
    getToken: async () => 'grow_hat_FIRST',
    refreshAfterUnauthorized: async () => {
      refreshed++;
      return refresh;
    },
  });
  return { api, f, refreshed: () => refreshed };
}

describe('normalizeApiUrl', () => {
  it('strips trailing slash and pasted base path', () => {
    expect(normalizeApiUrl('https://api.grow.codes/')).toBe(
      'https://api.grow.codes',
    );
    expect(normalizeApiUrl('https://api.grow.codes/api/v1/platform')).toBe(
      'https://api.grow.codes',
    );
  });

  it('allows http only for localhost', () => {
    expect(normalizeApiUrl('http://localhost:3000')).toBe(
      'http://localhost:3000',
    );
    expect(normalizeApiUrl('http://127.0.0.1:3000')).toBe(
      'http://127.0.0.1:3000',
    );
    expect(() => normalizeApiUrl('http://api.grow.codes')).toThrow(/https/);
  });

  it('rejects credentials, queries, fragments and junk', () => {
    expect(() => normalizeApiUrl('https://u:p@api.grow.codes')).toThrow();
    expect(() => normalizeApiUrl('https://api.grow.codes?x=1')).toThrow();
    expect(() => normalizeApiUrl('https://api.grow.codes#x')).toThrow();
    expect(() => normalizeApiUrl('ftp://api.grow.codes')).toThrow();
    expect(() => normalizeApiUrl('not a url')).toThrow(/Invalid API URL/);
  });
});

describe('error bodies', () => {
  it('reads Platform API, harness and OAuth shapes', () => {
    expect(
      parseErrorBody(
        { code: 'platform_api_forbidden_scope', message: 'Missing scope' },
        403,
      ),
    ).toEqual({
      code: 'platform_api_forbidden_scope',
      message: 'Missing scope',
    });
    expect(
      parseErrorBody(
        { error: { code: 'lease_not_holder', message: 'Not yours' } },
        409,
      ),
    ).toEqual({ code: 'lease_not_holder', message: 'Not yours' });
    expect(
      parseErrorBody(
        { error: 'invalid_grant', error_description: 'expired' },
        400,
      ),
    ).toEqual({ code: 'invalid_grant', message: 'expired' });
    expect(
      parseErrorBody({ message: ['a', 'b'], statusCode: 400 }, 400),
    ).toEqual({ code: 'http_400', message: 'a; b' });
    expect(parseErrorBody('Bad gateway', 502)).toEqual({
      code: 'http_502',
      message: 'Bad gateway',
    });
    expect(parseErrorBody(null, 500)).toEqual({
      code: 'http_500',
      message: 'Request failed with HTTP 500',
    });
  });

  it('maps status codes to exit codes', () => {
    expect(
      httpError(401, { code: 'platform_api_unauthorized', message: 'Invalid' })
        .exitCode,
    ).toBe(3);
    expect(
      httpError(403, { error: { code: 'harness_disabled', message: 'Off' } })
        .exitCode,
    ).toBe(4);
    expect(
      httpError(403, { error: { code: 'harness_session_limit', message: 'x' } })
        .message,
    ).toMatch(/Too many harness sessions/);
    expect(httpError(500, {}).exitCode).toBe(1);
  });

  it('a 429 shows what the server says and when to try again', () => {
    const said = (message: string, retryAfter?: string) =>
      httpError(429, { error: { code: 'c', message } }, retryAfter).message;
    const unavailable =
      'Grow could not check the limits in time. No limit was reached. Please try again in 1 second.';
    expect(said(unavailable, '1')).toBe(unavailable);
    expect(said('Too many waits at once.', '30')).toBe(
      'Too many waits at once; retry after 30 s',
    );
    expect(said('Too many waits at once.')).toBe('Too many waits at once.');
    expect(httpError(429, {}, '30').message).toBe(
      'Rate limited; retry after 30 s',
    );
    expect(httpError(429, '<html>busy</html>').message).toBe('Rate limited');
    expect(
      httpError(429, { code: 'limit_check_unavailable', message: 'x' }, '1'),
    ).toMatchObject({ code: 'limit_check_unavailable', retryAfterMs: 1000 });
  });

  it('keeps validation details and redacts tokens from messages', () => {
    const error = httpError(422, {
      error: { code: 'node_output_invalid', message: 'bad grow_hpt_abc123' },
      errors: [{ path: '/a', message: 'required' }],
    });
    expect(error.message).not.toContain('abc123');
    expect(error.details).toEqual([{ path: '/a', message: 'required' }]);
  });
});

describe('trace ID', () => {
  const TRACE = 'a'.repeat(32);
  const fail = (headers: Record<string, string>, status = 500) =>
    client([
      route('GET', `${BASE}/x`, () =>
        json({ code: 'broken', message: 'Broken' }, status, headers),
      ),
    ]).api.request('GET', 'x');

  it.each([500, 401, 403, 429])(
    'keeps x-trace-id of a failed answer (HTTP %i)',
    async (status) => {
      await expect(fail({ 'x-trace-id': TRACE }, status)).rejects.toMatchObject(
        { status, traceId: TRACE },
      );
    },
  );

  it('shows it as the last line and as its own JSON field', async () => {
    const error = await fail({ 'x-trace-id': TRACE }).catch((e: unknown) => e);
    expect(formatError(error, false)).toBe(
      `error: Broken (broken)\nTrace ID: ${TRACE}`,
    );
    expect(JSON.parse(formatError(error, true)).error).toEqual({
      code: 'broken',
      message: 'Broken',
      status: 500,
      traceId: TRACE,
    });
  });

  it.each([{}, { 'x-trace-id': 'not a trace id' }])(
    'an absent or malformed header changes nothing (%j)',
    async (headers) => {
      const error = await fail(headers as Record<string, string>).catch(
        (e: unknown) => e,
      );
      expect(formatError(error, false)).toBe('error: Broken (broken)');
      expect(JSON.parse(formatError(error, true)).error).not.toHaveProperty(
        'traceId',
      );
    },
  );

  it('remembers the trace ID of the last answer only', async () => {
    let headers: Record<string, string> = { 'x-trace-id': TRACE };
    const { api } = client([
      route('GET', `${BASE}/x`, () => json({}, 200, headers)),
    ]);
    await api.request('GET', 'x');
    expect(api.lastTraceId).toBe(TRACE);
    headers = {};
    await api.request('GET', 'x');
    expect(api.lastTraceId).toBeUndefined();
  });
});

describe('ApiClient', () => {
  it('waits for a pre-dispatch stack start and sends the original command exactly once after readiness', async () => {
    vi.useFakeTimers();
    try {
      const path = 'projects/p1/workspace/exec';
      const answers = [
        json({ error: { code: 'stack_starting' } }, 409),
        json({ code: 'stack_starting' }, 409),
        json({ done: true }),
      ];
      const { api, f } = client([
        route('POST', `${BASE}/${path}`, () => answers.shift() as Response),
      ]);
      const result = api.request('POST', path, { body: { command: 'run' } });
      await vi.advanceTimersByTimeAsync(19999);
      expect(f.requests).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(await result).toEqual({ done: true });
      expect(f.requests.map((req) => req.body)).toEqual(
        Array(3).fill('{"command":"run"}'),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['workspace/file', 409, 'stack_start_failed'],
    ['workspace/file', 403, 'stack_starting'],
    ['services/api/restart', 500, 'stack_starting'],
    ['stack/stop', 409, 'stack_starting'],
    ['workspace/file', 409, 'write_conflict'],
  ] as const)('does not retry %s on %i %s', async (routeName, status, code) => {
    const path = 'projects/p1/' + routeName;
    const { api, f } = client([
      route('POST', `${BASE}/${path}`, () => json({ code }, status)),
    ]);
    await expect(api.request('POST', path)).rejects.toMatchObject({ code });
    expect(f.requests).toHaveLength(1);
  });

  it('bounds a slow start even when the service keeps reporting pending', async () => {
    vi.useFakeTimers();
    try {
      const path = 'projects/p1/services/web/logs';
      const { api, f } = client([
        route('GET', `${BASE}/${path}`, () =>
          json({ code: 'stack_starting' }, 409),
        ),
      ]);
      const result = expect(api.request('GET', path)).rejects.toMatchObject({
        code: 'stack_start_timeout',
      });
      await vi.advanceTimersByTimeAsync(25 * 60000);
      await result;
      expect(f.requests).toHaveLength(150);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends bearer, attribution headers, JSON body and query, and never follows redirects', async () => {
    const { api, f } = client([
      route('POST', `${BASE}/projects/p1/workspace/exec`, () =>
        json({ ok: true }),
      ),
    ]);
    expect(
      await api.request('POST', 'projects/p1/workspace/exec', {
        body: { a: 1 },
        query: { x: 'y', skip: undefined, n: null },
      }),
    ).toEqual({ ok: true });
    const req = f.requests[0];
    expect(req.headers.get('authorization')).toBe('Bearer grow_hat_FIRST');
    expect(req.headers.get('x-grow-client-kind')).toBe('cli');
    expect(req.headers.get('x-grow-client-name')).toBe('growcodes');
    expect(req.headers.get('x-grow-client-version')).toMatch(/^\d+\.\d+\.\d+/);
    expect(req.headers.get('content-type')).toBe('application/json');
    expect(req.url.search).toBe('?x=y');
    expect(req.body).toBe('{"a":1}');
  });

  it('refreshes once after a 401 and retries', async () => {
    const answers = [
      json({ code: 'platform_api_unauthorized' }, 401),
      json([{ id: 'p' }]),
    ];
    const { api, f, refreshed } = client(
      [route('GET', `${BASE}/projects`, () => answers.shift() as Response)],
      'grow_hat_SECOND',
    );
    expect(await api.request('GET', 'projects')).toEqual([{ id: 'p' }]);
    expect(refreshed()).toBe(1);
    expect(f.requests[1].headers.get('authorization')).toBe(
      'Bearer grow_hat_SECOND',
    );
  });

  it('fails with exit 3 when a 401 cannot be refreshed', async () => {
    const { api } = client([
      route('GET', `${BASE}/projects`, () =>
        json({ code: 'platform_api_revoked_key', message: 'Revoked' }, 401),
      ),
    ]);
    await expect(api.request('GET', 'projects')).rejects.toMatchObject({
      exitCode: 3,
      code: 'platform_api_revoked_key',
    });
  });

  it('does not refresh twice in a row', async () => {
    const { api, refreshed } = client(
      [route('GET', `${BASE}/projects`, () => json({}, 401))],
      'grow_hat_SECOND',
    );
    await expect(api.request('GET', 'projects')).rejects.toMatchObject({
      exitCode: 3,
    });
    expect(refreshed()).toBe(1);
  });

  it('treats redirects as errors', async () => {
    const { api } = client([
      route(
        'GET',
        `${BASE}/projects`,
        () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://evil' },
          }),
      ),
    ]);
    await expect(api.request('GET', 'projects')).rejects.toMatchObject({
      status: 302,
    });
  });

  it('returns null for 204 and text for non-JSON bodies', async () => {
    const { api } = client([
      route(
        'POST',
        `${BASE}/harness/sessions/heartbeat`,
        () => new Response(null, { status: 204 }),
      ),
      route(
        'GET',
        `${BASE}/text`,
        () => new Response('plain', { status: 200 }),
      ),
    ]);
    expect(
      await api.request('POST', 'harness/sessions/heartbeat', { body: {} }),
    ).toBeNull();
    expect(await api.request('GET', 'text')).toBe('plain');
  });

  it('maps network failures and timeouts', async () => {
    const { api } = client([
      () => {
        throw new Error('connect ECONNREFUSED Bearer grow_hat_LEAK');
      },
    ]);
    const error = await api.request('GET', 'projects').catch((e: Error) => e);
    expect(error).toMatchObject({ code: 'network_error', exitCode: 1 });
    expect((error as Error).message).not.toContain('LEAK');
    const slow = client([
      () => {
        const e = new Error('t');
        e.name = 'TimeoutError';
        throw e;
      },
    ]);
    await expect(slow.api.request('GET', 'projects')).rejects.toThrow(
      /timed out/,
    );
    // A write may still run, so it must not look safe to repeat.
    await expect(slow.api.request('POST', 'projects')).rejects.toMatchObject({
      code: 'no_answer',
      message: expect.stringContaining('may still run'),
    });
    const lost = client([
      () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('x'), { code: 'UND_ERR_SOCKET' }),
        });
      },
    ]);
    await expect(lost.api.request('POST', 'projects')).rejects.toMatchObject({
      code: 'no_answer',
    });
    await expect(lost.api.request('GET', 'projects')).rejects.toMatchObject({
      code: 'network_error',
    });
  });

  it('anonymous requests carry no Authorization header', async () => {
    const { api, f } = client([route('GET', `${BASE}/x`, () => json({}))]);
    await api.request('GET', 'x', { anonymous: true });
    expect(f.requests[0].headers.get('authorization')).toBeNull();
  });
});
