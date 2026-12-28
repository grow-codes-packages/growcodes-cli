/**
 * Local stdio MCP server that forwards every JSON-RPC message to the remote
 * Grow MCP server (streamable HTTP) with the CLI's stored credential. Lets
 * harnesses that only speak stdio, or that cannot do OAuth, use Grow.
 */
import { usageError } from './errors.js';
import type { TokenProvider } from './http.js';
import {
  isLostConnection,
  LOST_WAIT_PAUSE_MS,
  lostWaitReply,
} from './mcp-wait.js';
import { redactSecrets } from './redact.js';
import { VERSION } from './version.js';

/** JSON-RPC message (opaque to the proxy). */
export type JsonRpcMessage = Record<string, unknown>;

/** Minimal transport surface shared by the SDK's stdio and HTTP transports. */
export interface MessageTransport {
  start(): Promise<void>;
  send(message: JsonRpcMessage): Promise<void>;
  close(): Promise<void>;
  /** Ends the session on the server (streamable HTTP transport only). */
  terminateSession?(): Promise<void>;
  onmessage?: (message: JsonRpcMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
}

/**
 * Validates the MCP endpoint (https, or http on localhost).
 *
 * @param value - URL text.
 */
export function normalizeMcpUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw usageError(`Invalid MCP URL: ${value}`);
  }
  const local =
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.hostname.endsWith('.localhost');
  if (
    url.username ||
    url.password ||
    url.hash ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && local))
  ) {
    throw usageError(
      'MCP URL must be https (http only for localhost) without credentials',
    );
  }
  return url.toString();
}

/**
 * fetch wrapper adding the bearer token, refreshing once after a 401.
 *
 * @param tokens - Token provider.
 * @param baseFetch - Underlying fetch.
 */
export function authorizedFetch(
  tokens: TokenProvider,
  baseFetch: typeof fetch,
): typeof fetch {
  /** Sends with a given token. */
  const send = (
    input: string | URL | Request,
    init: RequestInit | undefined,
    token: string,
  ): Promise<Response> => {
    const headers = new Headers(init?.headers);
    headers.set('authorization', `Bearer ${token}`);
    headers.set('user-agent', `growcodes-mcp-proxy/${VERSION}`);
    return baseFetch(input, { ...init, headers, redirect: 'manual' });
  };
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await send(input, init, await tokens.getToken());
    if (response.status !== 401) return response;
    const fresh = await tokens.refreshAfterUnauthorized().catch(() => null);
    if (!fresh) return response;
    await response.body?.cancel().catch(() => undefined);
    return send(input, init, fresh);
  }) as typeof fetch;
}

/** Header with the id of the session on the server. */
const SESSION_HEADER = 'mcp-session-id';

/** How long opening a new session may take. */
const REOPEN_TIMEOUT_MS = 30_000;

/**
 * fetch wrapper that opens a new session when the server no longer knows the
 * old one (404), as the MCP specification asks, and repeats the message once.
 * That is safe: a message for an unknown session did not run. The harness and
 * the SDK do not notice; they may go on using the old id.
 *
 * Only a message of the harness opens a session, not the event stream: an
 * idle harness must not take the place of a working one again and again.
 *
 * @param baseFetch - Underlying fetch.
 * @param onReopened - Completes the handshake (sends
 * `notifications/initialized` through the transport, which also opens the
 * event stream again).
 */
export function sessionFetch(
  baseFetch: typeof fetch,
  onReopened: () => Promise<void>,
): typeof fetch {
  let current: string | null = null;
  /** The harness's own `initialize` request. */
  let initialize: { input: string | URL | Request; init: RequestInit } | null =
    null;
  let reopening: Promise<boolean> | null = null;

  /** Opens a new session; false when the server does not give one. */
  const reopen = async (): Promise<boolean> => {
    if (!initialize) return false;
    const response = await baseFetch(initialize.input, {
      ...initialize.init,
      signal: AbortSignal.timeout(REOPEN_TIMEOUT_MS),
    });
    const id = response.headers.get(SESSION_HEADER);
    // The harness already has its answer to `initialize`.
    await response.text();
    if (!response.ok || !id) return false;
    current = id;
    await onReopened();
    return true;
  };

  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    /** Sends with the id of the current session. */
    const send = (): Promise<Response> => {
      const headers = new Headers(init.headers);
      if (current && headers.has(SESSION_HEADER))
        headers.set(SESSION_HEADER, current);
      return baseFetch(input, { ...init, headers });
    };
    const method = init.method === 'POST' ? messageMethod(init.body) : null;
    if (method === 'initialize') {
      const response = await send();
      if (response.ok) {
        const { signal: _signal, ...rest } = init;
        initialize = { input, init: rest };
        current = response.headers.get(SESSION_HEADER);
      }
      return response;
    }
    const used = current;
    const response = await send();
    // The end of a handshake is part of opening a session.
    if (
      response.status !== 404 ||
      !used ||
      init.method !== 'POST' ||
      method === 'notifications/initialized'
    )
      return response;
    if (current === used || reopening) {
      reopening ??= reopen()
        .catch(() => false)
        .finally(() => {
          reopening = null;
        });
      if (!(await reopening)) return response;
    }
    await response.body?.cancel().catch(() => undefined);
    return send();
  }) as typeof fetch;
}

/**
 * Method of the JSON-RPC message in a request body.
 *
 * @param body - Body of the SDK transport (JSON text).
 */
function messageMethod(body: unknown): unknown {
  if (typeof body !== 'string') return null;
  try {
    return (JSON.parse(body) as { method?: unknown } | null)?.method ?? null;
  } catch {
    return null;
  }
}

/**
 * JSON-RPC error reply for a request the remote side could not take.
 *
 * @param message - Original request.
 * @param error - Failure.
 */
export function errorReply(
  message: JsonRpcMessage,
  error: unknown,
): JsonRpcMessage | null {
  if (!('id' in message) || !('method' in message)) return null;
  const text = redactSecrets(
    error instanceof Error ? error.message : String(error),
  );
  const unauthorized = /401|unauthori[sz]ed/i.test(text);
  return {
    jsonrpc: '2.0',
    id: message.id,
    error: {
      code: -32000,
      message: unauthorized
        ? 'Grow login expired or missing. Run `growcodes login`.'
        : `Grow MCP request failed: ${text}`,
    },
  };
}

/** What tells the bridge that the harness is gone, and how long it waits. */
export interface BridgeOptions {
  /**
   * Stream the harness writes to (stdin). The SDK's stdio transport does not
   * watch for its end, so without it the bridge would outlive the harness.
   */
  input?: Pick<NodeJS.EventEmitter, 'once'>;
  /** Stream the harness reads from (stdout); an error means it is gone. */
  output?: Partial<Pick<NodeJS.EventEmitter, 'on'>>;
  /** Subscribes to Ctrl+C and SIGTERM; returns the unsubscribe function. */
  onInterrupt?: (handler: () => void) => () => void;
  /** How long requests still running at the end of the input may take. */
  drainMs?: number;
  /** How long ending the session on the server may take. */
  terminateMs?: number;
  /** Pause before a wait that did not reach Grow is answered. */
  lostWaitPauseMs?: number;
}

/**
 * Waits for a promise, but not longer than `ms`. Never rejects.
 *
 * @param work - Promise.
 * @param ms - Limit in milliseconds.
 */
function atMost(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void work
      .catch(() => undefined)
      .then(() => {
        clearTimeout(timer);
        resolve();
      });
  });
}

/**
 * Pipes messages both ways until either side closes, the harness closes its
 * end of stdin or stdout, or the process is asked to stop.
 *
 * @param local - Transport facing the harness (stdio).
 * @param remote - Transport facing Grow (HTTP).
 * @param log - Diagnostics sink (stderr; never stdout, which carries MCP).
 * @param options - Streams and signals that end the bridge, and time limits.
 */
export async function bridgeTransports(
  local: MessageTransport,
  remote: MessageTransport,
  log: (line: string) => void,
  options: BridgeOptions = {},
): Promise<void> {
  await new Promise<void>((resolve) => {
    let closed = false;
    let inputEnded = false;
    let drainTimer: NodeJS.Timeout | undefined;
    let unsubscribe: (() => void) | undefined;
    /** Ids of requests the harness still waits for. */
    const pending = new Set<unknown>();
    /** Closes both sides once. */
    const shutdown = (): void => {
      if (closed) return;
      closed = true;
      clearTimeout(drainTimer);
      const ended = remote.terminateSession
        ? atMost(remote.terminateSession(), options.terminateMs ?? 2_000)
        : Promise.resolve();
      void ended
        .then(() => Promise.allSettled([local.close(), remote.close()]))
        .then(() => {
          unsubscribe?.();
          resolve();
        });
    };
    /** Marks a request as answered; the last one ends a finished bridge. */
    const answered = (id: unknown): void => {
      pending.delete(id);
      if (inputEnded && pending.size === 0) shutdown();
    };
    /** No more requests can come: finish the running ones, then stop. */
    const onInputEnd = (): void => {
      if (inputEnded) return;
      inputEnded = true;
      if (pending.size === 0) shutdown();
      else drainTimer = setTimeout(shutdown, options.drainMs ?? 10_000);
    };
    options.input?.once('end', onInputEnd);
    options.input?.once('close', onInputEnd);
    options.output?.on?.('error', shutdown);
    unsubscribe = options.onInterrupt?.(shutdown);
    local.onmessage = (message) => {
      const isRequest = 'id' in message && 'method' in message;
      if (isRequest) pending.add(message.id);
      else if (message.method === 'notifications/cancelled')
        // A cancelled request gets no reply.
        answered((message.params as { requestId?: unknown })?.requestId);
      remote.send(message).catch((error: unknown) => {
        if (closed) return;
        log(
          `growcodes mcp: ${redactSecrets(String((error as Error)?.message ?? error))}`,
        );
        const again = isLostConnection(error) ? lostWaitReply(message) : null;
        const reply = again ?? errorReply(message, error);
        if (!reply) return;
        const send = (): void => {
          // Cancelled in the meantime, or the harness is gone.
          if (closed || !pending.has(message.id)) return;
          void local
            .send(reply)
            .catch(() => undefined)
            .then(() => answered(message.id));
        };
        if (again && !inputEnded)
          setTimeout(send, options.lostWaitPauseMs ?? LOST_WAIT_PAUSE_MS);
        else send();
      });
    };
    remote.onmessage = (message) => {
      const isReply = 'id' in message && !('method' in message);
      void local
        .send(message)
        .catch(() => undefined)
        .then(() => {
          if (isReply) answered(message.id);
        });
    };
    local.onclose = shutdown;
    remote.onclose = shutdown;
    local.onerror = (error) =>
      log(`growcodes mcp (stdio): ${redactSecrets(error.message)}`);
    remote.onerror = (error) => {
      // Closing aborts the open event stream; that is not a problem.
      if (!closed)
        log(`growcodes mcp (remote): ${redactSecrets(error.message)}`);
    };
    Promise.all([remote.start(), local.start()]).catch((error: unknown) => {
      log(
        `growcodes mcp: ${redactSecrets(String((error as Error)?.message ?? error))}`,
      );
      shutdown();
    });
  });
}
