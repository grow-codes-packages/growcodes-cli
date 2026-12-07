/**
 * Local stdio MCP server that forwards every JSON-RPC message to the remote
 * Grow MCP server (streamable HTTP) with the CLI's stored credential. Lets
 * harnesses that only speak stdio, or that cannot do OAuth, use Grow.
 */
import { usageError } from './errors.js';
import type { TokenProvider } from './http.js';
import { redactSecrets } from './redact.js';
import { VERSION } from './version.js';

/** JSON-RPC message (opaque to the proxy). */
export type JsonRpcMessage = Record<string, unknown>;

/** Minimal transport surface shared by the SDK's stdio and HTTP transports. */
export interface MessageTransport {
  start(): Promise<void>;
  send(message: JsonRpcMessage): Promise<void>;
  close(): Promise<void>;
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

/**
 * Pipes messages both ways until either side closes.
 *
 * @param local - Transport facing the harness (stdio).
 * @param remote - Transport facing Grow (HTTP).
 * @param log - Diagnostics sink (stderr; never stdout, which carries MCP).
 */
export async function bridgeTransports(
  local: MessageTransport,
  remote: MessageTransport,
  log: (line: string) => void,
): Promise<void> {
  await new Promise<void>((resolve) => {
    let closed = false;
    /** Closes both sides once. */
    const shutdown = (): void => {
      if (closed) return;
      closed = true;
      void Promise.allSettled([local.close(), remote.close()]).then(() =>
        resolve(),
      );
    };
    local.onmessage = (message) => {
      remote.send(message).catch((error: unknown) => {
        log(
          `growcodes mcp: ${redactSecrets(String((error as Error)?.message ?? error))}`,
        );
        const reply = errorReply(message, error);
        if (reply) void local.send(reply).catch(() => undefined);
      });
    };
    remote.onmessage = (message) => {
      void local.send(message).catch(() => undefined);
    };
    local.onclose = shutdown;
    remote.onclose = shutdown;
    local.onerror = (error) =>
      log(`growcodes mcp (stdio): ${redactSecrets(error.message)}`);
    remote.onerror = (error) =>
      log(`growcodes mcp (remote): ${redactSecrets(error.message)}`);
    Promise.all([remote.start(), local.start()]).catch((error: unknown) => {
      log(
        `growcodes mcp: ${redactSecrets(String((error as Error)?.message ?? error))}`,
      );
      shutdown();
    });
  });
}
