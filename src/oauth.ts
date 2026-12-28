/**
 * OAuth 2.1 client side of the Platform API authorization server:
 * device authorization grant (RFC 8628), refresh with rotation, revocation
 * (RFC 7009). Requests are form-encoded as the RFCs require.
 */
import {
  CLI_OAUTH_CLIENT_ID,
  DEVICE_CODE_GRANT_TYPE,
  PLATFORM_API_BASE_PATH,
} from './constants.js';
import { CliError, EXIT_CODES } from './errors.js';
import { clientHeaders, httpError, readBody, traceIdOf } from './http.js';
import { isOutage } from './listen/connection.js';
import { redactSecrets } from './redact.js';

/** Device authorization response (RFC 8628 §3.2), camel-cased. */
export interface DeviceAuthorization {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string | null;
  expiresIn: number;
  interval: number;
}

/** Token endpoint response, camel-cased. */
export interface TokenSet {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number | null;
  scope: string[];
}

/** Dependencies of the OAuth helpers. */
export interface OAuthDeps {
  fetch: typeof fetch;
  apiUrl: string;
  now(): number;
  sleep(ms: number): Promise<void>;
  clientId?: string;
}

/**
 * OAuth endpoint URL.
 *
 * @param apiUrl - API origin.
 * @param path - Path under `/api/v1/platform/oauth/`.
 */
export function oauthUrl(apiUrl: string, path: string): string {
  return `${apiUrl}${PLATFORM_API_BASE_PATH}/oauth/${path}`;
}

/**
 * POSTs a form and returns status + parsed body.
 *
 * @param deps - Dependencies.
 * @param path - OAuth path.
 * @param form - Form fields.
 */
async function postForm(
  deps: OAuthDeps,
  path: string,
  form: Record<string, string>,
): Promise<{
  status: number;
  body: unknown;
  retryAfter: string | null;
  traceId?: string;
}> {
  let response: Response;
  let body: unknown;
  try {
    response = await deps.fetch(oauthUrl(deps.apiUrl, path), {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        ...clientHeaders(),
      },
      body: new URLSearchParams(form).toString(),
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
    body = await readBody(response);
  } catch (error) {
    throw new CliError(
      `Cannot reach ${deps.apiUrl}: ${redactSecrets((error as Error)?.message ?? 'network error')}`,
      'network_error',
      EXIT_CODES.remote,
    );
  }
  return {
    status: response.status,
    body,
    retryAfter: response.headers.get('retry-after'),
    traceId: traceIdOf(response),
  };
}

/**
 * Reads a field in either snake_case or camelCase.
 *
 * @param body - Response object.
 * @param snake - snake_case name.
 */
function field(body: Record<string, unknown>, snake: string): unknown {
  const camel = snake.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
  return body[snake] ?? body[camel];
}

/**
 * Parses a token endpoint success body.
 *
 * @param body - Parsed body.
 * @param traceId - Trace ID of the answer.
 */
export function parseTokenSet(body: unknown, traceId?: string): TokenSet {
  const record = (body ?? {}) as Record<string, unknown>;
  const accessToken = field(record, 'access_token');
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new CliError(
      'Token response has no access token',
      'invalid_token_response',
      EXIT_CODES.remote,
      { traceId },
    );
  }
  const refresh = field(record, 'refresh_token');
  const expires = Number(field(record, 'expires_in'));
  const scope = field(record, 'scope');
  return {
    accessToken,
    refreshToken: typeof refresh === 'string' && refresh ? refresh : null,
    expiresIn: Number.isFinite(expires) && expires > 0 ? expires : null,
    scope:
      typeof scope === 'string'
        ? scope.split(/\s+/).filter(Boolean)
        : Array.isArray(scope)
          ? scope.map(String)
          : [],
  };
}

/**
 * Starts the device authorization grant.
 *
 * @param deps - Dependencies.
 * @param scopes - Requested scopes.
 */
export async function startDeviceAuthorization(
  deps: OAuthDeps,
  scopes: readonly string[],
): Promise<DeviceAuthorization> {
  const { status, body, retryAfter, traceId } = await postForm(
    deps,
    'device/code',
    {
      client_id: deps.clientId ?? CLI_OAUTH_CLIENT_ID,
      scope: scopes.join(' '),
    },
  );
  if (status >= 300) throw httpError(status, body, retryAfter, traceId);
  const record = (body ?? {}) as Record<string, unknown>;
  const deviceCode = field(record, 'device_code');
  const userCode = field(record, 'user_code');
  const verificationUri = field(record, 'verification_uri');
  if (
    typeof deviceCode !== 'string' ||
    typeof userCode !== 'string' ||
    typeof verificationUri !== 'string'
  ) {
    throw new CliError(
      'Invalid device authorization response',
      'invalid_device_response',
      EXIT_CODES.remote,
      { traceId },
    );
  }
  const complete = field(record, 'verification_uri_complete');
  const expiresIn = Number(field(record, 'expires_in'));
  const interval = Number(field(record, 'interval'));
  return {
    deviceCode,
    userCode,
    verificationUri,
    verificationUriComplete: typeof complete === 'string' ? complete : null,
    expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 900,
    interval: Number.isFinite(interval) && interval > 0 ? interval : 5,
  };
}

/**
 * Polls the token endpoint until the user approves, denies, or the code
 * expires. Honours `slow_down` (+5 s) as RFC 8628 §3.5 requires, and goes on
 * while the server cannot be reached.
 *
 * @param deps - Dependencies.
 * @param device - Device authorization from {@link startDeviceAuthorization}.
 */
export async function pollDeviceToken(
  deps: OAuthDeps,
  device: DeviceAuthorization,
): Promise<TokenSet> {
  const deadline = deps.now() + device.expiresIn * 1000;
  let intervalMs = device.interval * 1000;
  while (deps.now() < deadline) {
    await deps.sleep(intervalMs);
    let answer: Awaited<ReturnType<typeof postForm>>;
    try {
      answer = await postForm(deps, 'token', {
        grant_type: DEVICE_CODE_GRANT_TYPE,
        device_code: device.deviceCode,
        client_id: deps.clientId ?? CLI_OAUTH_CLIENT_ID,
      });
    } catch (error) {
      if (isOutage(error)) continue;
      throw error;
    }
    const { status, body, retryAfter, traceId } = answer;
    if (status < 300) return parseTokenSet(body, traceId);
    const record =
      body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const oauthError = typeof record.error === 'string' ? record.error : null;
    if (oauthError === 'authorization_pending') continue;
    if (oauthError === 'slow_down') {
      intervalMs += 5000;
      continue;
    }
    if (oauthError === 'access_denied') {
      throw new CliError(
        'Login was denied in the browser',
        'access_denied',
        EXIT_CODES.auth,
        { traceId },
      );
    }
    if (oauthError === 'expired_token') {
      throw new CliError(
        'The login code expired. Run `growcodes login` again.',
        'expired_token',
        EXIT_CODES.auth,
        { traceId },
      );
    }
    const error = httpError(status, body, retryAfter, traceId);
    if (!isOutage(error)) throw error;
    intervalMs = Math.max(intervalMs, error.retryAfterMs ?? 0);
  }
  throw new CliError(
    'The login code expired. Run `growcodes login` again.',
    'expired_token',
    EXIT_CODES.auth,
  );
}

/**
 * Exchanges a refresh token (the server rotates it; keep the new one).
 *
 * @param deps - Dependencies.
 * @param refreshToken - Current refresh token.
 */
export async function refreshTokens(
  deps: OAuthDeps,
  refreshToken: string,
): Promise<TokenSet> {
  const { status, body, retryAfter, traceId } = await postForm(deps, 'token', {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: deps.clientId ?? CLI_OAUTH_CLIENT_ID,
  });
  if (status >= 300) {
    const error = httpError(
      status === 400 ? 401 : status,
      body,
      retryAfter,
      traceId,
    );
    // The server restarts or is busy: it did not refuse the sign-in.
    if (isOutage(error)) throw error;
    throw new CliError(
      'Your login expired. Run `growcodes login`.',
      error.code,
      EXIT_CODES.auth,
      { status, traceId },
    );
  }
  return parseTokenSet(body, traceId);
}

/**
 * Revokes a token (best effort; RFC 7009 servers answer 200 for unknown tokens).
 *
 * @param deps - Dependencies.
 * @param token - Token to revoke.
 * @param hint - `access_token` or `refresh_token`.
 */
export async function revokeToken(
  deps: OAuthDeps,
  token: string,
  hint: 'access_token' | 'refresh_token',
): Promise<boolean> {
  try {
    const { status } = await postForm(deps, 'revoke', {
      token,
      token_type_hint: hint,
      client_id: deps.clientId ?? CLI_OAUTH_CLIENT_ID,
    });
    return status < 300;
  } catch {
    return false;
  }
}
