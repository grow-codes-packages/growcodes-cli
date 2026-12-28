import { describe, expect, it } from 'vitest';
import { CliError } from '../src/errors.js';
import {
  parseTokenSet,
  pollDeviceToken,
  refreshTokens,
  revokeToken,
  startDeviceAuthorization,
  type DeviceAuthorization,
  type OAuthDeps,
} from '../src/oauth.js';
import { API, BASE, json, makeRuntime, route, type Route } from './helpers.js';

/** OAuth deps over a fake runtime. */
function deps(routes: Route[]): {
  d: OAuthDeps;
  f: ReturnType<typeof makeRuntime>;
} {
  const f = makeRuntime({ routes });
  return {
    f,
    d: { fetch: f.rt.fetch, apiUrl: API, now: f.rt.now, sleep: f.rt.sleep },
  };
}

const DEVICE: DeviceAuthorization = {
  deviceCode: 'dev-code',
  userCode: 'ABCD-EFGH',
  verificationUri: 'https://user.grow.codes/oauth/device',
  verificationUriComplete: null,
  expiresIn: 60,
  interval: 5,
};

describe('device authorization', () => {
  it('posts a form with client id and scopes and parses snake_case', async () => {
    const { d, f } = deps([
      route('POST', `${BASE}/oauth/device/code`, () =>
        json({
          device_code: 'dc',
          user_code: 'WXYZ-1234',
          verification_uri: 'https://u/oauth/device',
          verification_uri_complete: 'https://u/oauth/device?code=WXYZ-1234',
          expires_in: 900,
          interval: 7,
        }),
      ),
    ]);
    const result = await startDeviceAuthorization(d, [
      'projects:read',
      'nodes:claim',
    ]);
    expect(result).toEqual({
      deviceCode: 'dc',
      userCode: 'WXYZ-1234',
      verificationUri: 'https://u/oauth/device',
      verificationUriComplete: 'https://u/oauth/device?code=WXYZ-1234',
      expiresIn: 900,
      interval: 7,
    });
    const req = f.requests[0];
    expect(req.headers.get('content-type')).toBe(
      'application/x-www-form-urlencoded',
    );
    expect(req.headers.get('x-grow-client-kind')).toBe('cli');
    const form = new URLSearchParams(req.body ?? '');
    expect(form.get('client_id')).toBe('growcodes-cli');
    expect(form.get('scope')).toBe('projects:read nodes:claim');
  });

  it('accepts camelCase and defaults interval/expiry', async () => {
    const { d } = deps([
      route('POST', `${BASE}/oauth/device/code`, () =>
        json({ deviceCode: 'dc', userCode: 'U', verificationUri: 'https://u' }),
      ),
    ]);
    const result = await startDeviceAuthorization(d, []);
    expect(result.interval).toBe(5);
    expect(result.expiresIn).toBe(900);
  });

  it('rejects malformed responses and maps policy errors', async () => {
    const bad = deps([
      route('POST', `${BASE}/oauth/device/code`, () =>
        json({ user_code: 'x' }),
      ),
    ]);
    await expect(startDeviceAuthorization(bad.d, [])).rejects.toThrow(
      /Invalid device authorization/,
    );
    const blocked = deps([
      route('POST', `${BASE}/oauth/device/code`, () =>
        json(
          { error: { code: 'plan_required', message: 'Plan required' } },
          403,
        ),
      ),
    ]);
    await expect(startDeviceAuthorization(blocked.d, [])).rejects.toMatchObject(
      { exitCode: 4, code: 'plan_required' },
    );
  });
});

describe('device token polling', () => {
  it('waits through authorization_pending and slow_down (+5 s) then succeeds', async () => {
    const answers = [
      json({ error: 'authorization_pending' }, 400),
      json({ error: 'slow_down' }, 400),
      json({ error: 'authorization_pending' }, 400),
      json({
        access_token: 'grow_hat_A',
        refresh_token: 'grow_hrt_R',
        expires_in: 3600,
        scope: 'projects:read nodes:claim',
        token_type: 'Bearer',
      }),
    ];
    const { d, f } = deps([
      route('POST', `${BASE}/oauth/token`, () => answers.shift() as Response),
    ]);
    const start = f.clock.now;
    const tokens = await pollDeviceToken(d, DEVICE);
    expect(tokens).toEqual({
      accessToken: 'grow_hat_A',
      refreshToken: 'grow_hrt_R',
      expiresIn: 3600,
      scope: ['projects:read', 'nodes:claim'],
    });
    expect(f.clock.now - start).toBe(5000 + 5000 + 10000 + 10000);
    const form = new URLSearchParams(f.requests[0].body ?? '');
    expect(form.get('grant_type')).toBe(
      'urn:ietf:params:oauth:grant-type:device_code',
    );
    expect(form.get('device_code')).toBe('dev-code');
  });

  it('fails on access_denied with exit code 3', async () => {
    const { d } = deps([
      route('POST', `${BASE}/oauth/token`, () =>
        json({ error: 'access_denied' }, 400, {
          'x-trace-id': 'a'.repeat(32),
        }),
      ),
    ]);
    await expect(pollDeviceToken(d, DEVICE)).rejects.toMatchObject({
      code: 'access_denied',
      exitCode: 3,
      traceId: 'a'.repeat(32),
    });
  });

  it('goes on while the server is away (GRO-3389)', async () => {
    const answers = [
      () => {
        throw new TypeError('fetch failed');
      },
      () => new Response('<html>', { status: 502 }),
      () => json({ access_token: 'grow_hat_A' }),
    ];
    const { d } = deps([
      route('POST', `${BASE}/oauth/token`, () => answers.shift()!()),
    ]);
    expect((await pollDeviceToken(d, DEVICE)).accessToken).toBe('grow_hat_A');
  });

  it('fails on expired_token', async () => {
    const { d } = deps([
      route('POST', `${BASE}/oauth/token`, () =>
        json({ error: 'expired_token' }, 400),
      ),
    ]);
    await expect(pollDeviceToken(d, DEVICE)).rejects.toMatchObject({
      code: 'expired_token',
    });
  });

  it('gives up when the code lifetime passes', async () => {
    const { d, f } = deps([
      route('POST', `${BASE}/oauth/token`, () =>
        json({ error: 'authorization_pending' }, 400),
      ),
    ]);
    await expect(
      pollDeviceToken(d, { ...DEVICE, expiresIn: 12 }),
    ).rejects.toMatchObject({ code: 'expired_token' });
    expect(f.requests.length).toBe(3);
  });

  it('surfaces unexpected server errors', async () => {
    const { d } = deps([
      route('POST', `${BASE}/oauth/token`, () =>
        json(
          { error: 'invalid_client', error_description: 'unknown client' },
          401,
        ),
      ),
    ]);
    await expect(pollDeviceToken(d, DEVICE)).rejects.toMatchObject({
      code: 'invalid_client',
      exitCode: 3,
    });
  });

  it('maps terms_required during polling to exit code 4', async () => {
    const { d } = deps([
      route('POST', `${BASE}/oauth/token`, () =>
        json(
          { error: { code: 'terms_required', message: 'Accept terms' } },
          403,
        ),
      ),
    ]);
    await expect(pollDeviceToken(d, DEVICE)).rejects.toMatchObject({
      code: 'terms_required',
      exitCode: 4,
    });
  });
});

describe('refresh and revoke', () => {
  it('refreshes with the refresh token', async () => {
    const { d, f } = deps([
      route('POST', `${BASE}/oauth/token`, () =>
        json({
          access_token: 'grow_hat_B',
          refresh_token: 'grow_hrt_C',
          expires_in: 3600,
        }),
      ),
    ]);
    expect((await refreshTokens(d, 'grow_hrt_OLD')).refreshToken).toBe(
      'grow_hrt_C',
    );
    const form = new URLSearchParams(f.requests[0].body ?? '');
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('grow_hrt_OLD');
  });

  it('turns a refused refresh (reuse detected) into a login error without echoing tokens', async () => {
    const { d } = deps([
      route('POST', `${BASE}/oauth/token`, () =>
        json(
          { error: 'invalid_grant', error_description: 'grow_hrt_OLD reused' },
          400,
          { 'x-trace-id': 'b'.repeat(32) },
        ),
      ),
    ]);
    const error = (await refreshTokens(d, 'grow_hrt_OLD').catch(
      (e: unknown) => e,
    )) as CliError;
    expect(error.exitCode).toBe(3);
    expect(error.traceId).toBe('b'.repeat(32));
    expect(error.message).not.toContain('grow_hrt_OLD');
  });

  it('revokes best effort', async () => {
    const ok = deps([
      route('POST', `${BASE}/oauth/revoke`, () => json(null, 200)),
    ]);
    expect(await revokeToken(ok.d, 'grow_hat_X', 'access_token')).toBe(true);
    expect(
      new URLSearchParams(ok.f.requests[0].body ?? '').get('token_type_hint'),
    ).toBe('access_token');
    const down = deps([
      () => {
        throw new Error('ECONNREFUSED');
      },
    ]);
    expect(await revokeToken(down.d, 'grow_hat_X', 'access_token')).toBe(false);
  });

  it('parseTokenSet requires an access token and accepts array scopes', () => {
    expect(() => parseTokenSet({})).toThrow(/no access token/);
    expect(
      parseTokenSet({ accessToken: 'a', scope: ['x'], expiresIn: 'nope' }),
    ).toEqual({
      accessToken: 'a',
      refreshToken: null,
      expiresIn: null,
      scope: ['x'],
    });
  });

  it('reports network failures as remote errors', async () => {
    const { d } = deps([
      () => {
        throw new Error('getaddrinfo ENOTFOUND');
      },
    ]);
    await expect(startDeviceAuthorization(d, [])).rejects.toMatchObject({
      code: 'network_error',
      exitCode: 1,
    });
  });
});
