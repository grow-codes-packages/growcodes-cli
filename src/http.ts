/**
 * Platform API HTTP client: bearer auth, client attribution headers, no
 * credentialed redirects, structured error mapping.
 */
import { PLATFORM_API_BASE_PATH, TRACE_ID_HEADER } from './constants.js';
import { CliError, EXIT_CODES, usageError } from './errors.js';
import { redactSecrets } from './redact.js';
import { VERSION } from './version.js';
import { HARNESS_CLIENT_HEADERS, HARNESS_ERROR_CODES } from './wire-types.js';

/** Query values; undefined entries are dropped. */
export type Query = Record<
  string,
  string | number | boolean | undefined | null
>;

/** Options of one request. */
export interface RequestOptions {
  query?: Query;
  body?: unknown;
  /** Request timeout (default 60 s). */
  timeoutMs?: number;
  /** Ends the request early. */
  signal?: AbortSignal;
  /** Skip the Authorization header. */
  anonymous?: boolean;
}

/** Supplies the bearer token and handles a 401 by refreshing once. */
export interface TokenProvider {
  /** Returns a valid access token or throws an auth error. */
  getToken(): Promise<string>;
  /** Called after a 401; returns a new token or null when no refresh is possible. */
  refreshAfterUnauthorized(): Promise<string | null>;
}

/** Codes that mean harness access is blocked by policy (exit code 4). */
const BLOCKED_CODES = new Set<string>([
  HARNESS_ERROR_CODES.planRequired,
  HARNESS_ERROR_CODES.termsRequired,
  HARNESS_ERROR_CODES.harnessDisabled,
  HARNESS_ERROR_CODES.sessionLimit,
]);

/** Friendly hints for policy errors. */
const BLOCKED_HINTS: Record<string, string> = {
  [HARNESS_ERROR_CODES.planRequired]:
    'Your plan does not include AI harness access. Upgrade in User Panel → Billing.',
  [HARNESS_ERROR_CODES.termsRequired]:
    'Accept the Connected AI Harness Terms in User Panel → Account → Connected AI.',
  [HARNESS_ERROR_CODES.harnessDisabled]:
    'AI harness access is turned off for your account right now.',
  [HARNESS_ERROR_CODES.sessionLimit]:
    'Too many harness sessions are connected. Close one or revoke it in User Panel.',
};

/**
 * Normalises an API origin: http(s), no credentials/query/fragment, and the
 * `/api/v1/platform` suffix removed when a user pasted it.
 *
 * @param value - URL text.
 */
export function normalizeApiUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw usageError(`Invalid API URL: ${value}`);
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw usageError(
      'API URL must be http(s) without credentials, query or fragment',
    );
  }
  const local =
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.hostname.endsWith('.localhost');
  if (url.protocol === 'http:' && !local) {
    throw usageError(
      'API URL must use https (http is allowed only for localhost)',
    );
  }
  return url
    .toString()
    .replace(/\/+$/, '')
    .replace(/\/api\/v1\/platform$/, '');
}

/**
 * Extracts `{code, message}` from the error bodies the Platform API, the
 * harness endpoints (`{error:{code}}`) and OAuth (`{error, error_description}`)
 * return.
 *
 * @param body - Parsed body (object or text).
 * @param status - HTTP status.
 */
export function parseErrorBody(
  body: unknown,
  status: number,
): { code: string; message: string } {
  const fallback = {
    code: `http_${status}`,
    message: `Request failed with HTTP ${status}`,
  };
  if (!body || typeof body !== 'object') {
    return typeof body === 'string' && body.trim()
      ? { ...fallback, message: body.trim().slice(0, 500) }
      : fallback;
  }
  const record = body as Record<string, unknown>;
  const nested =
    record.error && typeof record.error === 'object'
      ? (record.error as Record<string, unknown>)
      : null;
  const code =
    (typeof nested?.code === 'string' && nested.code) ||
    (typeof record.code === 'string' && record.code) ||
    (typeof record.error === 'string' && record.error) ||
    fallback.code;
  const rawMessage =
    (typeof nested?.message === 'string' && nested.message) ||
    (typeof record.error_description === 'string' &&
      record.error_description) ||
    (Array.isArray(record.message)
      ? record.message.join('; ')
      : typeof record.message === 'string'
        ? record.message
        : '') ||
    fallback.message;
  return { code, message: rawMessage };
}

/**
 * Reads the trace ID of an answer.
 *
 * @param response - Fetch response.
 * @returns 32 hex characters, or undefined when the header is absent (older
 * servers) or malformed.
 */
export function traceIdOf(response: Response): string | undefined {
  const value = response.headers.get(TRACE_ID_HEADER);
  return value && /^[0-9a-f]{32}$/.test(value) ? value : undefined;
}

/**
 * Wait time of a Retry-After header (seconds or a date).
 *
 * @param value - Header.
 * @returns Milliseconds, or undefined without a usable value.
 */
export function retryAfterMs(value?: string | null): number | undefined {
  if (!value?.trim()) return undefined;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(value) - Date.now();
  return ms > 0 ? ms : undefined;
}

/**
 * Text of a refusal with HTTP 429: what the server says, because it may not
 * be a limit at all (`limit_check_unavailable`), and when to try again.
 *
 * @param body - Parsed body.
 * @param message - Message of the body.
 * @param retryAfter - Retry-After header.
 */
function rateLimitMessage(
  body: unknown,
  message: string,
  retryAfter?: string | null,
): string {
  // A proxy answers with a page or nothing.
  const said =
    !!body &&
    typeof body === 'object' &&
    message !== parseErrorBody(null, 429).message;
  const text = said ? message.replace(/[.\s]+$/, '') : 'Rate limited';
  if (!retryAfter) return said ? message : text;
  return /\b(try|retry) (again )?(in|after)\b/i.test(text)
    ? message
    : `${text}; retry after ${retryAfter} s`;
}

/**
 * Maps an HTTP failure to a CliError with the right exit code.
 *
 * @param status - HTTP status.
 * @param body - Parsed body.
 * @param retryAfter - Retry-After header.
 * @param traceId - Trace ID of the answer.
 */
export function httpError(
  status: number,
  body: unknown,
  retryAfter?: string | null,
  traceId?: string,
): CliError {
  const { code, message } = parseErrorBody(body, status);
  const safe = redactSecrets(message);
  if (BLOCKED_CODES.has(code)) {
    return new CliError(
      `${safe}. ${BLOCKED_HINTS[code]}`,
      code,
      EXIT_CODES.blocked,
      { status, traceId },
    );
  }
  if (status === 401) {
    return new CliError(
      `${safe}. Run \`growcodes login\`.`,
      code,
      EXIT_CODES.auth,
      { status, traceId },
    );
  }
  if (status === 429) {
    return new CliError(
      rateLimitMessage(body, safe, retryAfter),
      code === `http_${status}` ? 'rate_limited' : code,
      EXIT_CODES.remote,
      { status, traceId, retryAfterMs: retryAfterMs(retryAfter) },
    );
  }
  const details =
    body && typeof body === 'object' && 'errors' in (body as object)
      ? (body as Record<string, unknown>).errors
      : undefined;
  return new CliError(safe, code, EXIT_CODES.remote, {
    status,
    details,
    traceId,
    retryAfterMs: retryAfterMs(retryAfter),
  });
}

/**
 * Parses a response body as JSON when possible, else text.
 *
 * @param response - Fetch response.
 */
export async function readBody(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Attribution headers the audit log uses.
 *
 * @param clientName - Client name (default `growcodes`).
 */
export function clientHeaders(
  clientName = 'growcodes',
): Record<string, string> {
  return {
    [HARNESS_CLIENT_HEADERS.clientKind]: 'cli',
    [HARNESS_CLIENT_HEADERS.clientName]: clientName,
    [HARNESS_CLIENT_HEADERS.clientVersion]: VERSION,
    'user-agent': `growcodes/${VERSION}`,
  };
}

/**
 * Service operations can return a pending start before they dispatch any
 * work. Only this explicit response can safely replay a write or command.
 */
const STACK_OPERATION =
  /^\/?projects\/[^/]+\/(?:workspace\/(?:file|exec|tree|search|git)|services\/[^/]+\/(?:logs|restart))$/;
/** Longest wait for a stack that starts before the work. */
export const STACK_WAIT_MS = 25 * 60_000;
/** Pause between two tries while the stack starts. */
export const STACK_POLL_MS = 10_000;

/**
 * The stack did not start in time; the work has not run.
 *
 * @param traceId - Trace ID of the last answer.
 */
export function stackStartTimeout(traceId?: string): CliError {
  return new CliError(
    'The stack is still starting after 25 minutes. Check stack status before retrying.',
    'stack_start_timeout',
    EXIT_CODES.remote,
    { traceId },
  );
}

/** Status of Cloudflare for a server that did not answer it in time. */
const PROXY_TIMEOUT_STATUS = 524;

/** Causes of a broken request that the server may have received. */
const LOST_CONNECTION = new Set([
  'ECONNRESET',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

/**
 * A call that was sent and got no answer: it may still run.
 *
 * @param server - Server name.
 * @param extra - HTTP status and trace ID, when known.
 */
export function noAnswerError(
  server: string,
  extra: { status?: number; traceId?: string } = {},
): CliError {
  return new CliError(
    `No answer from ${server}: the request timed out or the connection was lost. The call may still run there. Check its effect before you repeat it.`,
    'no_answer',
    EXIT_CODES.remote,
    extra,
  );
}

/** Platform API client. */
export class ApiClient {
  /** Trace ID of the last answer: for failures reported in a 2xx body. */
  lastTraceId?: string;

  /**
   * @param apiUrl - Normalised API origin.
   * @param fetchImpl - fetch implementation.
   * @param tokens - Token provider.
   */
  constructor(
    readonly apiUrl: string,
    private readonly fetchImpl: typeof fetch,
    private readonly tokens: TokenProvider,
  ) {}

  /**
   * Builds an absolute Platform API URL.
   *
   * @param path - Path under `/api/v1/platform` (leading slash optional).
   * @param query - Query parameters.
   */
  url(path: string, query?: Query): string {
    const url = new URL(
      `${this.apiUrl}${PLATFORM_API_BASE_PATH}/${path.replace(/^\/+/, '')}`,
    );
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== null)
        url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  /**
   * Refreshes credentials once on 401 and awaits a pending development stack.
   *
   * @param method - HTTP method.
   * @param path - Path under `/api/v1/platform`.
   * @param options - Query, body, timeout.
   */
  async request<T = unknown>(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<T> {
    let token = options.anonymous ? null : await this.tokens.getToken();
    const deadline = Date.now() + STACK_WAIT_MS;
    let refreshed = false;
    for (;;) {
      const response = await this.send(method, path, options, token);
      if (response.status === 401 && token && !refreshed) {
        const fresh = await this.tokens.refreshAfterUnauthorized();
        if (fresh) {
          await response.body?.cancel().catch(() => undefined);
          token = fresh;
          refreshed = true;
          continue;
        }
      }
      const traceId = traceIdOf(response);
      this.lastTraceId = traceId;
      if (response.status === PROXY_TIMEOUT_STATUS && method !== 'GET') {
        await response.body?.cancel().catch(() => undefined);
        throw noAnswerError(this.apiUrl, { status: response.status, traceId });
      }
      const body = await readBody(response).catch((error: unknown) => {
        throw this.requestFailure(method, error);
      });
      if (
        response.status === 409 &&
        token &&
        STACK_OPERATION.test(path) &&
        parseErrorBody(body, response.status).code === 'stack_starting'
      ) {
        if (Date.now() + STACK_POLL_MS >= deadline) {
          throw stackStartTimeout(traceId);
        }
        await new Promise<void>((resolve) =>
          setTimeout(resolve, STACK_POLL_MS),
        );
        continue;
      }
      if (response.status >= 300) {
        throw httpError(
          response.status,
          body,
          response.headers.get('retry-after'),
          traceId,
        );
      }
      return body as T;
    }
  }

  /**
   * Performs the HTTP call.
   *
   * @param method - HTTP method.
   * @param path - API path.
   * @param options - Request options.
   * @param token - Bearer token or null.
   */
  private async send(
    method: string,
    path: string,
    options: RequestOptions,
    token: string | null,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...clientHeaders(),
    };
    if (token) headers.authorization = `Bearer ${token}`;
    let body: string | undefined;
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    try {
      return await this.fetchImpl(this.url(path, options.query), {
        method,
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.any([
          AbortSignal.timeout(options.timeoutMs ?? 60_000),
          ...(options.signal ? [options.signal] : []),
        ]),
      });
    } catch (error) {
      throw this.requestFailure(method, error);
    }
  }

  /**
   * Explains a request without a complete answer.
   *
   * @param method - HTTP method; only a GET is safe to repeat.
   * @param error - Failure of fetch or of reading the body.
   */
  private requestFailure(method: string, error: unknown): CliError {
    const { name, message, cause } = (error ?? {}) as Error;
    const timedOut = name === 'TimeoutError' || name === 'AbortError';
    const code = (cause as { code?: string } | undefined)?.code ?? '';
    if (method !== 'GET' && (timedOut || LOST_CONNECTION.has(code)))
      return noAnswerError(this.apiUrl);
    return new CliError(
      timedOut
        ? `Request to ${this.apiUrl} timed out`
        : `Cannot reach ${this.apiUrl}: ${redactSecrets(message ?? 'network error')}`,
      'network_error',
      EXIT_CODES.remote,
    );
  }
}
