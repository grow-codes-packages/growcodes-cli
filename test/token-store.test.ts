import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TokenStore,
  encodePowerShell,
  fileBackend,
  macosKeychainBackend,
  secretServiceBackend,
  windowsDpapiBackend,
  type SecretBackend,
} from '../src/token-store.js';
import { makeRuntime } from './helpers.js';

const CRED = {
  kind: 'harness_oauth' as const,
  accessToken: 'grow_hat_SECRETACCESS',
  refreshToken: 'grow_hrt_SECRETREFRESH',
};

/** In-memory keychain double. */
function memoryBackend(
  opts: { available?: boolean; failSet?: boolean } = {},
): SecretBackend & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    name: 'secret-service',
    data,
    available: async () => opts.available ?? true,
    get: async (a) => data.get(a) ?? null,
    set: async (a, s) => {
      if (opts.failSet) throw new Error('locked');
      data.set(a, s);
    },
    delete: async (a) => {
      data.delete(a);
    },
  };
}

describe('file backend', () => {
  it('stores credentials in a 0600 file without plaintext tokens', async () => {
    const f = makeRuntime();
    const backend = fileBackend(f.configDir);
    await backend.set('https://api', JSON.stringify(CRED));
    const file = path.join(f.configDir, 'credentials.json');
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).not.toContain('grow_hat_SECRETACCESS');
    if (process.platform !== 'win32')
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse((await backend.get('https://api')) as string)).toEqual(
      CRED,
    );
    await backend.delete('https://api');
    expect(await backend.get('https://api')).toBeNull();
    await backend.delete('https://missing');
  });
});

describe('TokenStore', () => {
  it('prefers an available keychain and removes stale file copies', async () => {
    const f = makeRuntime();
    const file = fileBackend(f.configDir);
    await file.set(
      'acct',
      JSON.stringify({ kind: 'api_key', accessToken: 'old' }),
    );
    const keychain = memoryBackend();
    const store = new TokenStore(f.rt, f.configDir, [keychain]);
    expect(await store.preferredBackend()).toBe('secret-service');
    expect(await store.save('acct', CRED)).toBe('secret-service');
    expect(await file.get('acct')).toBeNull();
    expect(await store.load('acct')).toEqual(CRED);
  });

  it('falls back to the file when the keychain refuses', async () => {
    const f = makeRuntime();
    const store = new TokenStore(f.rt, f.configDir, [
      memoryBackend({ failSet: true }),
    ]);
    expect(await store.save('acct', CRED)).toBe('file');
    expect(await store.load('acct')).toEqual(CRED);
  });

  it('uses the file when no keychain is available', async () => {
    const f = makeRuntime();
    const store = new TokenStore(f.rt, f.configDir, [
      memoryBackend({ available: false }),
    ]);
    expect(await store.preferredBackend()).toBe('file');
  });

  it('GROWCODES_TOKEN_STORE=file forces the file backend', async () => {
    const f = makeRuntime({ env: { GROWCODES_TOKEN_STORE: 'file' } });
    const keychain = memoryBackend();
    const store = new TokenStore(f.rt, f.configDir, [keychain]);
    expect(await store.save('acct', CRED)).toBe('file');
    expect(keychain.data.size).toBe(0);
  });

  it('ignores corrupt entries and clears every backend', async () => {
    const f = makeRuntime();
    const keychain = memoryBackend();
    keychain.data.set('acct', 'not json');
    const store = new TokenStore(f.rt, f.configDir, [keychain]);
    expect(await store.load('acct')).toBeNull();
    await store.save('acct', CRED);
    await store.clear('acct');
    expect(await store.load('acct')).toBeNull();
  });

  it('keeps accounts separate', async () => {
    const f = makeRuntime();
    const store = new TokenStore(f.rt, f.configDir, []);
    await store.save('a', CRED);
    expect(await store.load('b')).toBeNull();
  });
});

describe('macOS keychain backend', () => {
  it('passes the secret on stdin, never in argv', async () => {
    const f = makeRuntime({
      platform: 'darwin',
      which: { security: '/usr/bin/security' },
      run: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    const backend = macosKeychainBackend(f.rt);
    expect(await backend.available()).toBe(true);
    await backend.set('https://api', JSON.stringify(CRED));
    const call = f.runs[0];
    expect(call.command).toBe('security');
    expect(call.args).toEqual(['-i']);
    expect(call.args.join(' ')).not.toContain('SECRET');
    expect(call.input).toContain('add-generic-password -U -s growcodes-cli');
    expect(call.input).not.toContain('grow_hat_SECRETACCESS');
  });

  it('reads and decodes the secret', async () => {
    const encoded = Buffer.from(JSON.stringify(CRED)).toString('base64');
    const f = makeRuntime({
      platform: 'darwin',
      run: () => ({ status: 0, stdout: `${encoded}\n`, stderr: '' }),
    });
    expect(
      JSON.parse((await macosKeychainBackend(f.rt).get('x')) as string),
    ).toEqual(CRED);
  });

  it('reports a missing entry as null and a refusal as an error', async () => {
    const f = makeRuntime({
      platform: 'darwin',
      run: () => ({ status: 44, stdout: '', stderr: 'could not be found' }),
    });
    const backend = macosKeychainBackend(f.rt);
    expect(await backend.get('x')).toBeNull();
    await expect(backend.set('x', 's')).rejects.toThrow(/refused/);
    const locked = makeRuntime({
      platform: 'darwin',
      run: () => ({ status: 36, stdout: '', stderr: 'not allowed' }),
    });
    await expect(macosKeychainBackend(locked.rt).get('x')).rejects.toThrow(
      /could not be read/,
    );
  });

  it('is unavailable on other platforms', async () => {
    expect(
      await macosKeychainBackend(
        makeRuntime({ platform: 'linux', which: { security: '/x' } }).rt,
      ).available(),
    ).toBe(false);
  });
});

describe('Linux secret-tool backend', () => {
  it('needs a D-Bus session and secret-tool', async () => {
    expect(
      await secretServiceBackend(
        makeRuntime({ which: { 'secret-tool': '/usr/bin/secret-tool' } }).rt,
      ).available(),
    ).toBe(false);
    const ok = makeRuntime({
      env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/bus' },
      which: { 'secret-tool': '/usr/bin/secret-tool' },
    });
    expect(await secretServiceBackend(ok.rt).available()).toBe(true);
  });

  it('stores via stdin with service/account attributes', async () => {
    const f = makeRuntime({
      run: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    await secretServiceBackend(f.rt).set('https://api', 'grow_hpt_SECRET');
    expect(f.runs[0].args).toEqual([
      'store',
      '--label=Grow Codes CLI',
      'service',
      'growcodes-cli',
      'account',
      'https://api',
    ]);
    expect(f.runs[0].input).toBe(
      Buffer.from('grow_hpt_SECRET').toString('base64'),
    );
  });

  it('tells a refused store or lookup from a missing entry', async () => {
    const f = makeRuntime({
      run: () => ({ status: 1, stdout: '', stderr: 'no keyring' }),
    });
    await expect(secretServiceBackend(f.rt).set('a', 's')).rejects.toThrow();
    await expect(secretServiceBackend(f.rt).get('a')).rejects.toThrow(
      /could not be read/,
    );
    const empty = makeRuntime({
      run: () => ({ status: 1, stdout: '', stderr: '' }),
    });
    expect(await secretServiceBackend(empty.rt).get('a')).toBeNull();
  });
});

describe('Windows DPAPI backend', () => {
  it('encodes PowerShell scripts as UTF-16LE base64', () => {
    expect(Buffer.from(encodePowerShell('ab'), 'base64')).toEqual(
      Buffer.from([0x61, 0, 0x62, 0]),
    );
  });

  it('protects via PowerShell stdin and stores only ciphertext', async () => {
    const f = makeRuntime({
      platform: 'win32',
      which: {
        powershell:
          'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      },
      run: (call) => {
        const script = Buffer.from(call.args[3], 'base64').toString('utf16le');
        if (script.includes('::Protect('))
          return { status: 0, stdout: 'Q0lQSEVS', stderr: '' };
        return { status: 0, stdout: JSON.stringify(CRED), stderr: '' };
      },
    });
    const backend = windowsDpapiBackend(f.rt, f.configDir);
    expect(await backend.available()).toBe(true);
    await backend.set('acct', JSON.stringify(CRED));
    expect(f.runs[0].args.slice(0, 3)).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
    ]);
    expect(f.runs[0].input).toBe(JSON.stringify(CRED));
    expect(f.runs[0].args.join(' ')).not.toContain('SECRET');
    const stored = fs.readFileSync(
      path.join(f.configDir, 'credentials.dpapi.json'),
      'utf8',
    );
    expect(stored).toContain('Q0lQSEVS');
    expect(stored).not.toContain('SECRET');
    expect(JSON.parse((await backend.get('acct')) as string)).toEqual(CRED);
    expect(f.runs[1].input).toBe('Q0lQSEVS');
  });

  it('is unavailable without PowerShell or off Windows', async () => {
    expect(
      await windowsDpapiBackend(
        makeRuntime({ platform: 'win32' }).rt,
        '/x',
      ).available(),
    ).toBe(false);
    expect(
      await windowsDpapiBackend(
        makeRuntime({ platform: 'linux', which: { pwsh: '/usr/bin/pwsh' } }).rt,
        '/x',
      ).available(),
    ).toBe(false);
  });

  it('reports an entry DPAPI cannot decrypt as unreadable', async () => {
    const f = makeRuntime({
      platform: 'win32',
      which: { pwsh: 'pwsh' },
      run: (call) => {
        const script = Buffer.from(call.args[3], 'base64').toString('utf16le');
        return script.includes('::Protect(')
          ? { status: 0, stdout: 'X', stderr: '' }
          : { status: 1, stdout: '', stderr: 'bad' };
      },
    });
    const backend = windowsDpapiBackend(f.rt, f.configDir);
    await backend.set('a', 's');
    await expect(backend.get('a')).rejects.toThrow(/DPAPI/);
  });
});
