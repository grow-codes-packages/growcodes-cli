/**
 * Cross-process OAuth refresh: many `growcodes` processes (the agents of
 * `growcodes listen` each run a `growcodes mcp` proxy) share one rotating
 * refresh token. Only one may refresh; the others must pick up the new token
 * from the store instead of reusing the old refresh token (which would revoke
 * the grant).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigStore } from '../src/config-store.js';
import { withFileLock } from '../src/file-lock.js';
import { AuthSession } from '../src/session.js';
import { TokenStore } from '../src/token-store.js';
import { API, BASE, json, makeRuntime, route, tempDir } from './helpers.js';

describe('refresh lock', () => {
  it('two sessions (two processes) refresh an expiring token exactly once', async () => {
    let refreshes = 0;
    const f = makeRuntime({
      env: { GROWCODES_TOKEN_STORE: 'file' },
      routes: [
        route('POST', `${BASE}/oauth/token`, async (req) => {
          refreshes += 1;
          const form = new URLSearchParams(req.body ?? '');
          expect(form.get('refresh_token')).toBe('grow_hrt_ONE');
          await new Promise((r) => setTimeout(r, 30));
          return json({
            access_token: 'grow_hat_TWO',
            refresh_token: 'grow_hrt_TWO',
            expires_in: 3600,
          });
        }),
      ],
    });
    const config = new ConfigStore(f.configDir);
    const seed = new AuthSession(
      f.rt,
      API,
      new TokenStore(f.rt, f.configDir),
      config,
    );
    await seed.saveCredential({
      kind: 'harness_oauth',
      accessToken: 'grow_hat_ONE',
      refreshToken: 'grow_hrt_ONE',
      // Expires within the refresh skew.
      expiresAt: new Date(f.clock.now + 30_000).toISOString(),
    });
    const sessions = Array.from(
      { length: 4 },
      () =>
        new AuthSession(
          f.rt,
          API,
          new TokenStore(f.rt, f.configDir),
          new ConfigStore(f.configDir),
        ),
    );
    const tokens = await Promise.all(sessions.map((s) => s.getToken()));
    expect(tokens).toEqual(Array(4).fill('grow_hat_TWO'));
    expect(refreshes).toBe(1);
    expect(fs.existsSync(sessions[0].refreshLockFile)).toBe(false);
    expect(path.dirname(sessions[0].refreshLockFile)).toBe(
      path.join(f.configDir, 'locks'),
    );
  });

  it('after a 401, a token another process already refreshed is used without refreshing again', async () => {
    let refreshes = 0;
    const f = makeRuntime({
      env: { GROWCODES_TOKEN_STORE: 'file' },
      routes: [
        route('POST', `${BASE}/oauth/token`, () => {
          refreshes += 1;
          return json({
            access_token: 'grow_hat_NEW',
            refresh_token: 'grow_hrt_NEW',
            expires_in: 3600,
          });
        }),
      ],
    });
    const a = new AuthSession(
      f.rt,
      API,
      new TokenStore(f.rt, f.configDir),
      new ConfigStore(f.configDir),
    );
    const b = new AuthSession(
      f.rt,
      API,
      new TokenStore(f.rt, f.configDir),
      new ConfigStore(f.configDir),
    );
    await a.saveCredential({
      kind: 'harness_oauth',
      accessToken: 'grow_hat_OLD',
      refreshToken: 'grow_hrt_OLD',
      expiresAt: new Date(f.clock.now + 3_600_000).toISOString(),
    });
    expect(await b.getToken()).toBe('grow_hat_OLD');
    // Process A refreshes after a 401 …
    expect(await a.refreshAfterUnauthorized()).toBe('grow_hat_NEW');
    // … then process B gets a 401 with the old token: it reads A's token.
    expect(await b.refreshAfterUnauthorized()).toBe('grow_hat_NEW');
    expect(refreshes).toBe(1);
  });

  it('clears a stale lock left by a crashed process and times out on a live one', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'locks', 'x.lock');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '1 crashed');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(file, old, old);
    expect(await withFileLock(file, async () => 'ok')).toBe('ok');
    expect(fs.existsSync(file)).toBe(false);
    fs.writeFileSync(file, '2 alive');
    await expect(
      withFileLock(file, async () => 'never', { timeoutMs: 100, retryMs: 10 }),
    ).rejects.toMatchObject({ code: 'lock_timeout' });
    fs.rmSync(file);
    // Serialises work in one process too.
    const order: string[] = [];
    await Promise.all(
      ['a', 'b', 'c'].map((name) =>
        withFileLock(file, async () => {
          order.push(`${name}+`);
          await new Promise((r) => setTimeout(r, 5));
          order.push(`${name}-`);
        }),
      ),
    );
    for (let i = 0; i < order.length; i += 2)
      expect(order[i + 1]).toBe(order[i].replace('+', '-'));
  });
});
