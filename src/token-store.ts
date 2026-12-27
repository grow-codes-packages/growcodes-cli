/**
 * Credential storage: OS keychain when available (macOS `security`, Linux
 * `secret-tool`, Windows DPAPI via PowerShell), else a 0600 JSON file under
 * the CLI config directory. Secrets are passed to helper programs on stdin,
 * never on the command line.
 */
import path from 'node:path';
import { KEYCHAIN_SERVICE, ENV } from './constants.js';
import { CliError, EXIT_CODES } from './errors.js';
import { readJsonObject, writeFileAtomic } from './fs-utils.js';
import type { Runtime } from './runtime.js';
import type { PlatformCredentialKind } from './wire-types.js';

/** What the CLI keeps for one API origin. */
export interface StoredCredential {
  kind: PlatformCredentialKind;
  accessToken: string;
  refreshToken?: string | null;
  /** ISO time the access token expires (OAuth only). */
  expiresAt?: string | null;
  clientId?: string;
  scopes?: string[];
}

/** Names of the storage backends. */
export type BackendName =
  'macos-keychain' | 'secret-service' | 'windows-dpapi' | 'file';

/** One place secrets can be kept. */
export interface SecretBackend {
  name: BackendName;
  /** Whether the backend can be used on this machine. */
  available(): Promise<boolean>;
  /**
   * Reads an entry: null when there is none.
   *
   * @param account - Entry key (API origin).
   * @throws When the backend cannot be read (locked, no permission, timeout).
   */
  get(account: string): Promise<string | null>;
  /**
   * @param account - Entry key.
   * @param secret - Secret text.
   */
  set(account: string, secret: string): Promise<void>;
  /**
   * @param account - Entry key.
   */
  delete(account: string): Promise<void>;
}

/** Result of {@link TokenStore.read}. */
export interface StoreReading {
  /** Newest credential found, or null. */
  credential: StoredCredential | null;
  /** When it was saved (ms); 0 for entries of CLI versions before 0.9.0. */
  savedAt: number;
  /** Whether a backend could not be read (it may hold a credential). */
  unreadable: boolean;
}

/** Exit status of `security` when the keychain has no such entry. */
const MACOS_ITEM_NOT_FOUND = 44;

/**
 * Encodes a secret into a shell- and keychain-safe charset.
 *
 * @param text - Secret text.
 */
function toB64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

/**
 * Decodes {@link toB64}.
 *
 * @param text - Base64 text.
 */
function fromB64(text: string): string {
  return Buffer.from(text.trim(), 'base64').toString('utf8');
}

/**
 * A JSON map file backend (`account → value`).
 *
 * @param file - File path.
 * @param name - Backend name for reporting.
 * @param encode - Transform applied before writing.
 * @param decode - Transform applied after reading.
 */
function jsonMapBackend(
  file: string,
  name: BackendName,
  encode: (secret: string) => Promise<string>,
  decode: (stored: string) => Promise<string | null>,
  available: () => Promise<boolean>,
): SecretBackend {
  /** Reads the whole map. */
  const read = async (): Promise<Record<string, string>> =>
    ((await readJsonObject(file)) ?? {}) as Record<string, string>;
  return {
    name,
    available,
    async get(account) {
      const stored = (await read())[account];
      return typeof stored === 'string' ? decode(stored) : null;
    },
    async set(account, secret) {
      const map = await read();
      map[account] = await encode(secret);
      await writeFileAtomic(file, `${JSON.stringify(map, null, 2)}\n`, 0o600);
    },
    async delete(account) {
      const map = await read();
      if (!(account in map)) return;
      delete map[account];
      await writeFileAtomic(file, `${JSON.stringify(map, null, 2)}\n`, 0o600);
    },
  };
}

/**
 * Plain 0600 file backend (fallback everywhere).
 *
 * @param configDir - CLI config directory.
 */
export function fileBackend(configDir: string): SecretBackend {
  return jsonMapBackend(
    path.join(configDir, 'credentials.json'),
    'file',
    async (secret) => toB64(secret),
    async (stored) => fromB64(stored),
    async () => true,
  );
}

/**
 * macOS login keychain via `/usr/bin/security`. The secret is written through
 * `security -i` on stdin so it never appears in the process list.
 *
 * @param rt - Runtime.
 */
export function macosKeychainBackend(rt: Runtime): SecretBackend {
  return {
    name: 'macos-keychain',
    async available() {
      return (
        rt.platform === 'darwin' && (await rt.runner.which('security')) !== null
      );
    },
    async get(account) {
      const result = await rt.runner.run('security', [
        'find-generic-password',
        '-s',
        KEYCHAIN_SERVICE,
        '-a',
        account,
        '-w',
      ]);
      if (!result.error && result.status === MACOS_ITEM_NOT_FOUND) return null;
      if (result.error || result.status !== 0)
        throw new Error('macOS keychain could not be read');
      return fromB64(result.stdout);
    },
    async set(account, secret) {
      const command = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a "${account.replace(/"/g, '')}" -l "Grow Codes CLI" -w ${toB64(secret)}\n`;
      const result = await rt.runner.run('security', ['-i'], {
        input: command,
      });
      if (result.error || result.status !== 0 || /error/i.test(result.stderr)) {
        throw new Error('macOS keychain refused the credential');
      }
    },
    async delete(account) {
      await rt.runner.run('security', [
        'delete-generic-password',
        '-s',
        KEYCHAIN_SERVICE,
        '-a',
        account,
      ]);
    },
  };
}

/**
 * Linux Secret Service (GNOME Keyring, KWallet) via `secret-tool`.
 *
 * @param rt - Runtime.
 */
export function secretServiceBackend(rt: Runtime): SecretBackend {
  const attrs = (account: string): string[] => [
    'service',
    KEYCHAIN_SERVICE,
    'account',
    account,
  ];
  return {
    name: 'secret-service',
    async available() {
      if (rt.platform !== 'linux' && rt.platform !== 'freebsd') return false;
      if (!rt.env.DBUS_SESSION_BUS_ADDRESS) return false;
      return (await rt.runner.which('secret-tool')) !== null;
    },
    async get(account) {
      const result = await rt.runner.run('secret-tool', [
        'lookup',
        ...attrs(account),
      ]);
      // `secret-tool` ends with 1 and prints nothing when there is no entry.
      if (result.error || (result.status !== 0 && result.stderr.trim()))
        throw new Error('Secret Service could not be read');
      if (result.status !== 0 || !result.stdout.trim()) return null;
      return fromB64(result.stdout);
    },
    async set(account, secret) {
      const result = await rt.runner.run(
        'secret-tool',
        ['store', '--label=Grow Codes CLI', ...attrs(account)],
        { input: toB64(secret) },
      );
      if (result.error || result.status !== 0) {
        throw new Error('Secret Service refused the credential');
      }
    },
    async delete(account) {
      await rt.runner.run('secret-tool', ['clear', ...attrs(account)]);
    },
  };
}

/**
 * Builds a PowerShell `-EncodedCommand` argument (UTF-16LE base64).
 *
 * @param script - PowerShell script.
 */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/** DPAPI protect: stdin = plaintext, stdout = base64 ciphertext. */
const DPAPI_PROTECT = [
  'Add-Type -AssemblyName System.Security',
  '$t = [Console]::In.ReadToEnd()',
  '$b = [Text.Encoding]::UTF8.GetBytes($t)',
  "$e = [Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser')",
  '[Console]::Out.Write([Convert]::ToBase64String($e))',
].join('; ');

/** DPAPI unprotect: stdin = base64 ciphertext, stdout = plaintext. */
const DPAPI_UNPROTECT = [
  'Add-Type -AssemblyName System.Security',
  '$c = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
  "$d = [Security.Cryptography.ProtectedData]::Unprotect($c, $null, 'CurrentUser')",
  '[Console]::Out.Write([Text.Encoding]::UTF8.GetString($d))',
].join('; ');

/**
 * Windows DPAPI (CurrentUser scope) via PowerShell; ciphertext is kept in
 * `credentials.dpapi.json` under the config directory.
 *
 * @param rt - Runtime.
 * @param configDir - CLI config directory.
 */
export function windowsDpapiBackend(
  rt: Runtime,
  configDir: string,
): SecretBackend {
  let shell: string | null | undefined;
  /** Finds powershell.exe (Windows PowerShell) or pwsh. */
  const findShell = async (): Promise<string | null> => {
    if (shell !== undefined) return shell;
    shell =
      (await rt.runner.which('powershell')) ?? (await rt.runner.which('pwsh'));
    return shell;
  };
  /** Runs a DPAPI script with the payload on stdin. */
  const runScript = async (script: string, input: string): Promise<string> => {
    const exe = await findShell();
    if (!exe) throw new Error('PowerShell not found');
    const result = await rt.runner.run(
      exe,
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        encodePowerShell(script),
      ],
      { input },
    );
    if (result.error || result.status !== 0)
      throw new Error('DPAPI call failed');
    return result.stdout;
  };
  return jsonMapBackend(
    path.join(configDir, 'credentials.dpapi.json'),
    'windows-dpapi',
    async (secret) => (await runScript(DPAPI_PROTECT, secret)).trim(),
    async (stored) => runScript(DPAPI_UNPROTECT, stored),
    async () => rt.platform === 'win32' && (await findShell()) !== null,
  );
}

/** Credential store choosing the best backend for this machine. */
export class TokenStore {
  private readonly backends: SecretBackend[];
  private readonly fallback: SecretBackend;

  /**
   * @param rt - Runtime.
   * @param configDir - CLI config directory.
   * @param backends - Override the backend list (tests).
   */
  constructor(
    private readonly rt: Runtime,
    configDir: string,
    backends?: SecretBackend[],
  ) {
    this.fallback = fileBackend(configDir);
    const keychains = backends ?? [
      macosKeychainBackend(rt),
      secretServiceBackend(rt),
      windowsDpapiBackend(rt, configDir),
    ];
    const forced = rt.env[ENV.tokenStore];
    this.backends = forced === 'file' ? [] : keychains;
  }

  /** Backends to try, keychains first, file last. */
  private async candidates(): Promise<SecretBackend[]> {
    const usable: SecretBackend[] = [];
    for (const backend of this.backends) {
      try {
        if (await backend.available()) usable.push(backend);
      } catch {
        // unusable backend
      }
    }
    return [...usable, this.fallback];
  }

  /**
   * Name of the backend a save would use first.
   */
  async preferredBackend(): Promise<BackendName> {
    return (await this.candidates())[0].name;
  }

  /**
   * Saves a credential, falling back to the file when a keychain fails. Every
   * write is read back: a keychain may report success without saving. The
   * entry carries its save time, so an older copy that could not be removed
   * from another backend never wins (see {@link read}).
   *
   * @param account - API origin.
   * @param credential - Credential to keep.
   * @returns Name of the backend that stored it.
   */
  async save(
    account: string,
    credential: StoredCredential,
  ): Promise<BackendName> {
    const savedAt = Math.max(
      this.rt.now(),
      (await this.read(account)).savedAt + 1,
    );
    const secret = JSON.stringify({ ...credential, savedAt });
    for (const backend of await this.candidates()) {
      try {
        await backend.set(account, secret);
        if ((await backend.get(account)) !== secret) continue;
        for (const other of await this.candidates()) {
          if (other !== backend)
            await other.delete(account).catch(() => undefined);
        }
        return backend.name;
      } catch {
        // try the next backend
      }
    }
    throw new CliError(
      'Could not store the credential',
      'token_store_failed',
      EXIT_CODES.remote,
    );
  }

  /**
   * Loads the newest credential of an API origin.
   *
   * @param account - API origin.
   */
  async load(account: string): Promise<StoredCredential | null> {
    return (await this.read(account)).credential;
  }

  /**
   * Reads every backend and returns the newest credential. Tells "nothing
   * stored" apart from "could not be read": a process that cannot see the
   * stored sign-in must not renew with an older one from memory.
   *
   * @param account - API origin.
   */
  async read(account: string): Promise<StoreReading> {
    const newest: StoreReading = {
      credential: null,
      savedAt: 0,
      unreadable: false,
    };
    for (const backend of await this.candidates()) {
      let secret: string | null;
      try {
        secret = await backend.get(account);
      } catch {
        newest.unreadable = true;
        continue;
      }
      if (!secret) continue;
      try {
        const { savedAt, ...credential } = JSON.parse(
          secret,
        ) as StoredCredential & { savedAt?: unknown };
        if (typeof credential.accessToken !== 'string') continue;
        const at = typeof savedAt === 'number' ? savedAt : 0;
        if (newest.credential && at <= newest.savedAt) continue;
        newest.credential = credential;
        newest.savedAt = at;
      } catch {
        // corrupt entry: ignore
      }
    }
    return newest;
  }

  /**
   * Removes the credential of an API origin from every backend.
   *
   * @param account - API origin.
   */
  async clear(account: string): Promise<void> {
    for (const backend of await this.candidates()) {
      await backend.delete(account).catch(() => undefined);
    }
  }
}
