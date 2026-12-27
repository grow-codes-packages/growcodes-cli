/**
 * Login session for one API origin: loads the stored credential, refreshes
 * OAuth access tokens before they expire (and once after a 401), and saves
 * rotated refresh tokens. Refreshes are serialised across processes with a
 * lock file and the store is re-read under the lock, so many `growcodes`
 * processes (for example the agents of `growcodes listen`, each with its own
 * `growcodes mcp` proxy) never reuse one rotating refresh token: the server
 * ends the whole connection when it sees an exchanged one again. A process
 * that cannot read the store therefore never renews from memory.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  ACCESS_TOKEN_REFRESH_SKEW_SECONDS,
  CLI_OAUTH_CLIENT_ID,
  ENV,
} from './constants.js';
import type { ConfigStore } from './config-store.js';
import { authError, CliError, EXIT_CODES } from './errors.js';
import { withFileLock } from './file-lock.js';
import type { TokenProvider } from './http.js';
import { refreshTokens, type TokenSet } from './oauth.js';
import type { Runtime } from './runtime.js';
import type {
  StoredCredential,
  StoreReading,
  TokenStore,
} from './token-store.js';
import {
  HARNESS_TOKEN_PREFIXES,
  type PlatformCredentialKind,
} from './wire-types.js';

/**
 * Credential kind implied by a token prefix.
 *
 * @param token - Raw token.
 */
export function credentialKindOf(token: string): PlatformCredentialKind {
  if (token.startsWith(HARNESS_TOKEN_PREFIXES.oauthAccess))
    return 'harness_oauth';
  if (token.startsWith(HARNESS_TOKEN_PREFIXES.personal))
    return 'harness_personal';
  return 'api_key';
}

/** Reads of an unreadable store before giving up, and the pause between them. */
const STORE_READ_ATTEMPTS = 3;
const STORE_READ_PAUSE_MS = 250;

/** The store has an entry this process cannot read (or may have one). */
function unreadableError(): CliError {
  return new CliError(
    'The saved sign-in cannot be read right now (keychain locked or no access). Unlock it or run `growcodes login`.',
    'token_store_unreadable',
    EXIT_CODES.remote,
  );
}

/** Token provider bound to one API origin. */
export class AuthSession implements TokenProvider {
  private cached: StoredCredential | null | undefined;
  private inflight: Promise<StoredCredential> | null = null;
  /** Time of a renewed credential no backend could save (kept in memory). */
  private unsavedAt: number | null = null;
  /** Whether the last look into the store failed instead of finding nothing. */
  private unreadable = false;

  /**
   * @param rt - Runtime.
   * @param apiUrl - Normalised API origin (also the store account).
   * @param store - Token store.
   * @param config - Config store (credential metadata).
   */
  constructor(
    private readonly rt: Runtime,
    readonly apiUrl: string,
    private readonly store: TokenStore,
    private readonly config: ConfigStore,
  ) {}

  /** Whether the credential comes from GROWCODES_TOKEN. */
  get fromEnvironment(): boolean {
    return Boolean(this.rt.env[ENV.token]);
  }

  /**
   * Current credential (environment first, then the store).
   */
  async credential(): Promise<StoredCredential | null> {
    const envToken = this.rt.env[ENV.token]?.trim();
    if (envToken)
      return { kind: credentialKindOf(envToken), accessToken: envToken };
    if (this.cached === undefined) {
      const { credential, unreadable } = await this.readStore();
      this.unreadable = unreadable && !credential;
      // Nothing found is not remembered: a sign-in elsewhere is seen later.
      if (!credential) return null;
      this.cached = credential;
    }
    return this.cached;
  }

  /**
   * Returns a usable access token, refreshing an expiring OAuth token. When
   * the renewal fails for a passing reason (network, busy lock, unreadable
   * store), a token that is still valid stays in use.
   */
  async getToken(): Promise<string> {
    const credential = await this.credential();
    if (!credential) throw this.unreadable ? unreadableError() : authError();
    if (!this.expiring(credential)) return credential.accessToken;
    if (!credential.refreshToken)
      throw authError('Your login expired. Run `growcodes login`.');
    try {
      return (await this.refresh(credential)).accessToken;
    } catch (error) {
      const refused =
        error instanceof CliError && error.exitCode === EXIT_CODES.auth;
      const valid = Date.parse(credential.expiresAt ?? '') > this.rt.now();
      if (refused || !valid) throw error;
      return credential.accessToken;
    }
  }

  /**
   * Whether an access token expires within the refresh skew.
   *
   * @param credential - Credential.
   */
  private expiring(credential: StoredCredential): boolean {
    const expiresAt = credential.expiresAt
      ? Date.parse(credential.expiresAt)
      : NaN;
    return (
      Number.isFinite(expiresAt) &&
      expiresAt - ACCESS_TOKEN_REFRESH_SKEW_SECONDS * 1000 <= this.rt.now()
    );
  }

  /** Lock file that serialises refreshes of this API origin across processes. */
  get refreshLockFile(): string {
    const id = createHash('sha256')
      .update(this.apiUrl)
      .digest('hex')
      .slice(0, 16);
    return path.join(
      path.dirname(this.config.file),
      'locks',
      `refresh-${id}.lock`,
    );
  }

  /**
   * After a 401: refresh once if possible.
   */
  async refreshAfterUnauthorized(): Promise<string | null> {
    const credential = await this.credential();
    if (!credential?.refreshToken || this.fromEnvironment) return null;
    return (await this.refresh(credential)).accessToken;
  }

  /**
   * Exchanges the refresh token and stores the rotated pair. One refresh at a
   * time per process (shared promise) and across processes (lock file); under
   * the lock the store is read again, and a token another process already
   * refreshed is used instead of refreshing a second time.
   *
   * @param credential - Credential whose access token is expiring or was refused.
   */
  private refresh(credential: StoredCredential): Promise<StoredCredential> {
    this.inflight ??= withFileLock(this.refreshLockFile, () =>
      this.refreshLocked(credential),
    ).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  /**
   * Resolves when no renewal is running: ending the process in the middle of
   * one could lose the new refresh token after the old one is spent.
   */
  async settled(): Promise<void> {
    await this.inflight?.catch(() => undefined);
  }

  /**
   * Refresh body, run while holding the lock.
   *
   * @param credential - Credential seen before taking the lock.
   */
  private async refreshLocked(
    credential: StoredCredential,
  ): Promise<StoredCredential> {
    const stored = await this.readStore();
    const latest = stored.credential;
    const keptHere =
      this.unsavedAt !== null &&
      !!this.cached &&
      (!latest || this.unsavedAt > stored.savedAt);
    if (
      !keptHere &&
      latest &&
      latest.accessToken !== credential.accessToken &&
      !this.expiring(latest)
    ) {
      return this.adopt(latest);
    }
    if (!keptHere && !latest) {
      if (stored.unreadable) throw unreadableError();
      // Logged out in another process: look again at the next call.
      this.cached = undefined;
      throw authError();
    }
    const base = (keptHere ? this.cached : latest) as StoredCredential;
    if (!base.refreshToken)
      throw authError('Your login expired. Run `growcodes login`.');
    let set: TokenSet;
    try {
      set = await refreshTokens(
        {
          fetch: this.rt.fetch,
          apiUrl: this.apiUrl,
          now: this.rt.now,
          sleep: this.rt.sleep,
          clientId: base.clientId ?? CLI_OAUTH_CLIENT_ID,
        },
        base.refreshToken,
      );
    } catch (error) {
      // A new sign-in may have been saved while the server refused this one.
      const now = (await this.store.read(this.apiUrl)).credential;
      if (now && now.accessToken !== base.accessToken && !this.expiring(now))
        return this.adopt(now);
      throw error;
    }
    return this.saveRenewed(set, base.clientId, stored.savedAt);
  }

  /**
   * Reads the store, a few times when it cannot be read.
   */
  private async readStore(): Promise<StoreReading> {
    for (let attempt = 1; ; attempt += 1) {
      const reading = await this.store.read(this.apiUrl);
      if (
        reading.credential ||
        !reading.unreadable ||
        attempt >= STORE_READ_ATTEMPTS
      )
        return reading;
      await this.rt.sleep(STORE_READ_PAUSE_MS);
    }
  }

  /**
   * Uses a credential another process saved.
   *
   * @param credential - Stored credential.
   */
  private adopt(credential: StoredCredential): StoredCredential {
    this.cached = credential;
    this.unsavedAt = null;
    return credential;
  }

  /**
   * Saves a renewed token pair. The old refresh token is spent, so a pair
   * that cannot be saved stays in use here instead of being lost.
   *
   * @param set - Token endpoint result.
   * @param clientId - OAuth client id.
   * @param replacedAt - Save time of the credential it replaces.
   */
  private async saveRenewed(
    set: TokenSet,
    clientId: string | undefined,
    replacedAt: number,
  ): Promise<StoredCredential> {
    const credential = this.toCredential(set, clientId);
    try {
      await this.saveCredential(credential);
    } catch {
      if (this.cached !== credential) {
        if (this.unsavedAt === null)
          this.rt.io.stderr.write(
            'Warning: the renewed sign-in could not be saved. This process keeps working; other growcodes processes may ask you to run `growcodes login`.\n',
          );
        this.cached = credential;
        this.unsavedAt = Math.max(this.rt.now(), replacedAt + 1);
      }
    }
    return credential;
  }

  /**
   * Credential of a token endpoint result.
   *
   * @param set - Token endpoint result.
   * @param clientId - OAuth client id.
   */
  private toCredential(
    set: TokenSet,
    clientId = CLI_OAUTH_CLIENT_ID,
  ): StoredCredential {
    return {
      kind: 'harness_oauth',
      accessToken: set.accessToken,
      refreshToken: set.refreshToken,
      expiresAt: set.expiresIn
        ? new Date(this.rt.now() + set.expiresIn * 1000).toISOString()
        : null,
      clientId,
      scopes: set.scope,
    };
  }

  /**
   * Stores an OAuth token set.
   *
   * @param set - Token endpoint result.
   * @param clientId - OAuth client id.
   */
  async saveTokenSet(
    set: TokenSet,
    clientId = CLI_OAUTH_CLIENT_ID,
  ): Promise<StoredCredential> {
    const credential = this.toCredential(set, clientId);
    await this.saveCredential(credential);
    return credential;
  }

  /**
   * Stores any credential and its non-secret metadata.
   *
   * @param credential - Credential.
   */
  async saveCredential(credential: StoredCredential): Promise<string> {
    const backend = await this.store.save(this.apiUrl, credential);
    this.adopt(credential);
    await this.config.update((config) => {
      config.credentials = {
        ...(config.credentials ?? {}),
        [this.apiUrl]: {
          kind: credential.kind,
          backend,
          expiresAt: credential.expiresAt ?? null,
          scopes: credential.scopes ?? [],
          savedAt: new Date(this.rt.now()).toISOString(),
        },
      };
    });
    return backend;
  }

  /**
   * Forgets the stored credential.
   */
  async clear(): Promise<void> {
    await this.store.clear(this.apiUrl);
    this.cached = null;
    this.unsavedAt = null;
    await this.config.update((config) => {
      if (config.credentials) delete config.credentials[this.apiUrl];
    });
  }
}
