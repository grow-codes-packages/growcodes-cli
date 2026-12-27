/**
 * Renewal of a sign-in shared by many `growcodes` processes when the place
 * the credential is kept misbehaves (GRO-3280): no process may present a
 * refresh token that another one already exchanged, because the server then
 * ends the whole connection.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigStore } from '../src/config-store.js';
import { withFileLock } from '../src/file-lock.js';
import { AuthSession } from '../src/session.js';
import { TokenStore, type SecretBackend } from '../src/token-store.js';
import { API, BASE, json, makeRuntime, route, tempDir } from './helpers.js';

const HOUR = 3_600_000;

/** Token endpoint double that rotates and ends the grant on any reuse. */
function rotatingServer() {
  const state = { used: new Set<string>(), revoked: false, issued: 1 };
  const handler = route('POST', `${BASE}/oauth/token`, async (req) => {
    const presented =
      new URLSearchParams(req.body ?? '').get('refresh_token') ?? '';
    await new Promise((r) => setTimeout(r, 5));
    if (state.revoked || state.used.has(presented)) {
      state.revoked = true;
      return json({ error: 'invalid_grant' }, 400);
    }
    state.used.add(presented);
    state.issued += 1;
    return json({
      access_token: `grow_hat_${state.issued}`,
      refresh_token: `grow_hrt_${state.issued}`,
      expires_in: 3600,
    });
  });
  return { state, handler };
}

/** Keychain shared by the processes of one test. */
interface SharedKeychain {
  data: Map<string, string>;
}

/** One process' view of the shared keychain. */
function keychainView(
  shared: SharedKeychain,
  rules: {
    canWrite?: () => boolean;
    canRead?: () => boolean;
    lies?: boolean;
  } = {},
): SecretBackend {
  return {
    name: 'macos-keychain',
    available: async () => true,
    get: async (account) => {
      if (rules.canRead && !rules.canRead()) throw new Error('locked');
      return shared.data.get(account) ?? null;
    },
    set: async (account, secret) => {
      if (rules.lies) return;
      if (rules.canWrite && !rules.canWrite()) throw new Error('refused');
      shared.data.set(account, secret);
    },
    delete: async (account) => {
      if (rules.canWrite && !rules.canWrite()) throw new Error('refused');
      shared.data.delete(account);
    },
  };
}

/** Runtime, server and a factory of processes that share them. */
function setup() {
  const server = rotatingServer();
  const f = makeRuntime({ routes: [server.handler] });
  const shared: SharedKeychain = { data: new Map() };
  const process = (rules?: Parameters<typeof keychainView>[1]): AuthSession =>
    new AuthSession(
      f.rt,
      API,
      new TokenStore(f.rt, f.configDir, [keychainView(shared, rules)]),
      new ConfigStore(f.configDir),
    );
  const signIn = (session: AuthSession): Promise<string> =>
    session.saveCredential({
      kind: 'harness_oauth',
      accessToken: 'grow_hat_1',
      refreshToken: 'grow_hrt_1',
      expiresAt: new Date(f.clock.now + HOUR).toISOString(),
    });
  return { ...server, f, shared, process, signIn };
}

describe('renewal with a misbehaving credential store', () => {
  it('a process that cannot write the keychain does not leave the used key for the others', async () => {
    const { state, f, process, signIn } = setup();
    const listener = process();
    await signIn(listener);
    const sandboxed = process({ canWrite: () => false });
    expect(await sandboxed.getToken()).toBe('grow_hat_1');
    f.clock.now += HOUR - 60_000;
    expect(await sandboxed.getToken()).toBe('grow_hat_2');
    expect(await listener.getToken()).toBe('grow_hat_2');
    expect(await process().getToken()).toBe('grow_hat_2');
    expect(state.revoked).toBe(false);
  });

  it('a keychain that reports success without saving is noticed', async () => {
    const { state, f, process, signIn } = setup();
    const listener = process();
    await signIn(listener);
    const other = process({ lies: true });
    f.clock.now += HOUR - 60_000;
    expect(await other.getToken()).toBe('grow_hat_2');
    expect(await listener.getToken()).toBe('grow_hat_2');
    expect(state.revoked).toBe(false);
  });

  it('settled() waits until a running renewal is saved (GRO-3306)', async () => {
    const { f, shared, process, signIn } = setup();
    const session = process();
    await signIn(session);
    await session.settled(); // nothing running: resolves at once
    f.clock.now += HOUR - 60_000;
    const renewal = session.getToken();
    await expect
      .poll(() => fs.existsSync(session.refreshLockFile), { interval: 1 })
      .toBe(true);
    await session.settled();
    expect([...shared.data.values()].join()).toContain('grow_hrt_2');
    expect(await renewal).toBe('grow_hat_2');
  });

  it('a process that cannot read the store keeps its valid key and never renews from memory', async () => {
    const { state, f, process, signIn } = setup();
    let readable = true;
    const a = process();
    await signIn(a);
    const b = process({ canRead: () => readable });
    expect(await b.getToken()).toBe('grow_hat_1');
    readable = false;
    f.clock.now += HOUR - 60_000;
    expect(await a.getToken()).toBe('grow_hat_2');
    // Still valid for a minute: work goes on with it.
    expect(await b.getToken()).toBe('grow_hat_1');
    f.clock.now += 120_000;
    await expect(b.getToken()).rejects.toMatchObject({
      code: 'token_store_unreadable',
    });
    expect(state.revoked).toBe(false);
    readable = true;
    expect(await b.getToken()).toBe('grow_hat_2');
    expect(state.issued).toBe(2);
  });

  it('keeps a renewed key in use when no place can save it', async () => {
    const { state, f, process, signIn } = setup();
    let writable = true;
    const session = process({ canWrite: () => writable });
    await signIn(session);
    writable = false;
    const file = path.join(f.configDir, 'credentials.json');
    fs.rmSync(file, { force: true });
    fs.mkdirSync(file);
    f.clock.now += HOUR - 60_000;
    expect(await session.getToken()).toBe('grow_hat_2');
    f.clock.now += HOUR;
    expect(await session.getToken()).toBe('grow_hat_3');
    expect(state.revoked).toBe(false);
  });

  it('24 processes survive 30 renewals, some of them without keychain access', async () => {
    const { state, f, process, signIn } = setup();
    const first = process();
    await signIn(first);
    const all = [
      first,
      ...Array.from({ length: 23 }, (_, i) =>
        process(
          i % 5 === 0
            ? { canWrite: () => false }
            : i % 7 === 0
              ? { lies: true }
              : {},
        ),
      ),
    ];
    await Promise.all(all.map((s) => s.getToken()));
    for (let round = 0; round < 30; round += 1) {
      f.clock.now += HOUR - 60_000;
      const shift = round % all.length;
      const order = [...all.slice(shift), ...all.slice(0, shift)];
      const tokens = await Promise.all(order.map((s) => s.getToken()));
      expect(new Set(tokens).size).toBe(1);
    }
    expect(state.revoked).toBe(false);
    expect(state.issued).toBe(31);
  }, 60_000);

  it('a new sign-in in another terminal is picked up by a running process', async () => {
    const { f, state, process, signIn } = setup();
    const listener = process();
    await signIn(listener);
    state.revoked = true;
    await expect(listener.refreshAfterUnauthorized()).rejects.toMatchObject({
      exitCode: 3,
    });
    state.revoked = false;
    await process().saveCredential({
      kind: 'harness_oauth',
      accessToken: 'grow_hat_again',
      refreshToken: 'grow_hrt_again',
      expiresAt: new Date(f.clock.now + HOUR).toISOString(),
    });
    expect(await listener.refreshAfterUnauthorized()).toBe('grow_hat_again');
  });

  it('says so when the store cannot be read at the start, and recovers', async () => {
    const { process, signIn } = setup();
    await signIn(process());
    let readable = false;
    const late = process({ canRead: () => readable });
    await expect(late.getToken()).rejects.toMatchObject({
      code: 'token_store_unreadable',
    });
    readable = true;
    expect(await late.getToken()).toBe('grow_hat_1');
  });

  it('does not sign in again from memory after a logout in another terminal', async () => {
    const { state, f, process, signIn } = setup();
    const listener = process();
    await signIn(listener);
    await process().clear();
    f.clock.now += HOUR;
    await expect(listener.getToken()).rejects.toMatchObject({ exitCode: 3 });
    expect(state.issued).toBe(1);
  });
});

describe('lock ownership', () => {
  it('a slow holder keeps its lock', async () => {
    const file = path.join(tempDir(), 'slow.lock');
    const order: string[] = [];
    await Promise.all([
      withFileLock(
        file,
        async () => {
          order.push('a+');
          await new Promise((r) => setTimeout(r, 400));
          order.push('a-');
        },
        { staleMs: 100 },
      ),
      (async () => {
        await new Promise((r) => setTimeout(r, 20));
        await withFileLock(file, async () => void order.push('b'), {
          staleMs: 100,
          retryMs: 5,
        });
      })(),
    ]);
    expect(order).toEqual(['a+', 'a-', 'b']);
  });

  it('a holder whose lock was taken over does not remove the new one', async () => {
    const file = path.join(tempDir(), 'taken.lock');
    await withFileLock(file, async () => {
      fs.writeFileSync(file, 'someone else');
    });
    expect(fs.readFileSync(file, 'utf8')).toBe('someone else');
  });
});
