/**
 * Login session for one API origin: loads the stored credential, refreshes
 * OAuth access tokens before they expire (and once after a 401), and saves
 * rotated refresh tokens.
 */
import {
  ACCESS_TOKEN_REFRESH_SKEW_SECONDS,
  CLI_OAUTH_CLIENT_ID,
  ENV,
} from './constants.js';
import type { ConfigStore } from './config-store.js';
import { authError } from './errors.js';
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
    const expiresAt = credential.expiresAt
      ? Date.parse(credential.expiresAt)
      : NaN;
    const expiring =
      Number.isFinite(expiresAt) &&
      expiresAt - ACCESS_TOKEN_REFRESH_SKEW_SECONDS * 1000 <= this.rt.now();
    if (!expiring) return credential.accessToken;
    if (!credential.refreshToken)
      throw authError('Your login expired. Run `growcodes login`.');
    return (await this.refresh(credential)).accessToken;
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
   * Exchanges the refresh token and stores the rotated pair.
   *
   * @param credential - Current credential.
   */
  private async refresh(
    credential: StoredCredential,
  ): Promise<StoredCredential> {
    const set = await refreshTokens(
      {
        fetch: this.rt.fetch,
        apiUrl: this.apiUrl,
        now: this.rt.now,
        sleep: this.rt.sleep,
        clientId: credential.clientId ?? CLI_OAUTH_CLIENT_ID,
      },
      credential.refreshToken as string,
    );
    return this.saveTokenSet(set, credential.clientId);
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
