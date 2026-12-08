/**
 * Login session for one API origin: loads the stored credential, refreshes
 * OAuth access tokens before they expire (and once after a 401), and saves
 * rotated refresh tokens. Refreshes are serialised across processes with a
 * lock file and the store is re-read under the lock, so many `growcodes`
 * processes (for example the agents of `growcodes listen`, each with its own
 * `growcodes mcp` proxy) never reuse one rotating refresh token.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  ACCESS_TOKEN_REFRESH_SKEW_SECONDS,
  CLI_OAUTH_CLIENT_ID,
  ENV,
} from './constants.js';
import type { ConfigStore } from './config-store.js';
import { authError } from './errors.js';
import { withFileLock } from './file-lock.js';
import type { TokenProvider } from './http.js';
import { refreshTokens, type TokenSet } from './oauth.js';
import type { Runtime } from './runtime.js';
import type { StoredCredential, TokenStore } from './token-store.js';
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

/** Token provider bound to one API origin. */
export class AuthSession implements TokenProvider {
  private cached: StoredCredential | null | undefined;
  private inflight: Promise<StoredCredential> | null = null;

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
    if (this.cached === undefined)
      this.cached = await this.store.load(this.apiUrl);
    return this.cached;
  }

  /**
   * Returns a usable access token, refreshing an expiring OAuth token.
   */
  async getToken(): Promise<string> {
    const credential = await this.credential();
    if (!credential) throw authError();
    if (!this.expiring(credential)) return credential.accessToken;
    if (!credential.refreshToken)
      throw authError('Your login expired. Run `growcodes login`.');
    return (await this.refresh(credential)).accessToken;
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
   * Refresh body, run while holding the lock.
   *
   * @param credential - Credential seen before taking the lock.
   */
  private async refreshLocked(
    credential: StoredCredential,
  ): Promise<StoredCredential> {
    const latest = await this.store.load(this.apiUrl).catch(() => null);
    if (
      latest &&
      latest.accessToken !== credential.accessToken &&
      !this.expiring(latest)
    ) {
      this.cached = latest;
      return latest;
    }
    const base = latest?.refreshToken ? latest : credential;
    if (!base.refreshToken)
      throw authError('Your login expired. Run `growcodes login`.');
    const set = await refreshTokens(
      {
        fetch: this.rt.fetch,
        apiUrl: this.apiUrl,
        now: this.rt.now,
        sleep: this.rt.sleep,
        clientId: base.clientId ?? CLI_OAUTH_CLIENT_ID,
      },
      base.refreshToken,
    );
    return this.saveTokenSet(set, base.clientId);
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
    const credential: StoredCredential = {
      kind: 'harness_oauth',
      accessToken: set.accessToken,
      refreshToken: set.refreshToken,
      expiresAt: set.expiresIn
        ? new Date(this.rt.now() + set.expiresIn * 1000).toISOString()
        : null,
      clientId,
      scopes: set.scope,
    };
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
    this.cached = credential;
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
    await this.config.update((config) => {
      if (config.credentials) delete config.credentials[this.apiUrl];
    });
  }
}
