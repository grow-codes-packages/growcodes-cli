/**
 * Calls that can take minutes. A plain request gets no byte until the call
 * has ended, and Cloudflare in front of Grow ends a request that is silent
 * for about two minutes. So these calls go over the event stream of the Grow
 * MCP server, which sends signs of life. When the stream cannot be opened,
 * nothing has run yet and the plain request is used.
 */
import type { CommandContext } from './commands/types.js';
import { CliError, EXIT_CODES } from './errors.js';
import {
  httpError,
  noAnswerError,
  parseErrorBody,
  readBody,
  STACK_POLL_MS,
  STACK_WAIT_MS,
  stackStartTimeout,
} from './http.js';
import { SseParser } from './listen/sse.js';
import { authorizedFetch, normalizeMcpUrl } from './mcp-proxy.js';
import { VERSION } from './version.js';

/** How long opening the stream may take before the plain request is used. */
const OPEN_TIMEOUT_MS = 10_000;

/** How long ending the session may take. */
const CLOSE_TIMEOUT_MS = 2_000;

/** Id of the tool call in its session. */
const CALL_ID = 2;

/** Newest MCP protocol version this client speaks. */
const PROTOCOL_VERSION = '2025-06-18';

/** Codes of the MCP server for a Platform API that did not answer it. */
const UNKNOWN_RESULT_CODES = new Set([
  'platform_timeout',
  'platform_unreachable',
]);

/** One long call, as a tool of the MCP server and as a plain request. */
export interface LongCall {
  /** MCP tool and its arguments. */
  tool: string;
  args: Record<string, unknown>;
  /** The same call as `POST <path>` of the Platform API. */
  path: string;
  body: unknown;
  /** How long to wait for the answer. */
  timeoutMs: number;
}

/** The server did not take the call, so nothing has run. */
class NotAcceptedError extends Error {}

/** A JSON-RPC answer. */
interface RpcReply {
  id?: unknown;
  result?: Record<string, unknown>;
  error?: { message?: unknown };
}

/**
 * Runs a long call and returns the body of its Platform API answer.
 *
 * @param ctx - Command context.
 * @param call - The call.
 * @throws {CliError} The failure of the call, or `no_answer` when nobody
 * knows whether it ran.
 */
export async function longCall<T>(
  ctx: CommandContext,
  call: LongCall,
): Promise<T> {
  // Another API without its own MCP URL: the login must not go to production.
  const sameServer =
    ctx.urlSources.mcpUrl !== 'default' || ctx.urlSources.apiUrl === 'default';
  if (sameServer) {
    try {
      return (await overStream(ctx, call)) as T;
    } catch (error) {
      if (!(error instanceof NotAcceptedError)) throw error;
    }
  }
  return ctx.api().request<T>('POST', call.path, {
    body: call.body,
    timeoutMs: call.timeoutMs,
  });
}

/**
 * Runs a call in an MCP session of its own.
 *
 * @param ctx - Command context.
 * @param call - The call.
 * @throws {NotAcceptedError} The server did not take the call.
 */
async function overStream(
  ctx: CommandContext,
  call: LongCall,
): Promise<unknown> {
  const url = normalizeMcpUrl(ctx.mcpUrl);
  const send = authorizedFetch(ctx.session, ctx.rt.fetch);
  const headers: Record<string, string> = {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
  };
  /** Posts one JSON-RPC message. */
  const post = (message: object, timeoutMs: number): Promise<Response> =>
    send(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
      signal: AbortSignal.timeout(timeoutMs),
    });

  try {
    try {
      const opened = await post(
        {
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: 'growcodes', version: VERSION },
          },
        },
        OPEN_TIMEOUT_MS,
      );
      const session = opened.headers.get('mcp-session-id');
      if (session) headers['mcp-session-id'] = session;
      const version = (await readReply(opened, 1))?.result?.protocolVersion;
      if (typeof version !== 'string')
        throw new NotAcceptedError('No MCP session');
      headers['mcp-protocol-version'] = version;
      const ready = await post(
        { method: 'notifications/initialized' },
        OPEN_TIMEOUT_MS,
      );
      await ready.body?.cancel();
      if (!ready.ok) throw new NotAcceptedError('No MCP session');
    } catch (error) {
      throw new NotAcceptedError((error as Error)?.message);
    }

    const deadline = Date.now() + STACK_WAIT_MS;
    for (;;) {
      const { data, error, status, traceId } = await callTool(
        post,
        call,
        ctx.apiUrl,
      );
      ctx.api().lastTraceId = traceId;
      if (!error) return data;
      const { code } = parseErrorBody({ error }, status);
      if (UNKNOWN_RESULT_CODES.has(code))
        throw noAnswerError(ctx.apiUrl, { status, traceId });
      if (code !== 'stack_starting')
        throw httpError(
          status,
          { error, ...(error.details ? { errors: error.details } : {}) },
          null,
          traceId,
        );
      // Nothing has run: the stack starts first.
      if (Date.now() + STACK_POLL_MS >= deadline)
        throw stackStartTimeout(traceId);
      await new Promise<void>((resolve) => setTimeout(resolve, STACK_POLL_MS));
    }
  } finally {
    if (headers['mcp-session-id'])
      await send(url, {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(CLOSE_TIMEOUT_MS),
      })
        .then((response) => response.body?.cancel())
        .catch(() => undefined);
  }
}

/** What a tool answered: the Platform API body, or its error. */
interface ToolAnswer {
  data?: unknown;
  error?: Record<string, unknown>;
  status: number;
  traceId?: string;
}

/**
 * Sends the tool call and waits for its answer.
 *
 * @param post - Posts a JSON-RPC message of the session.
 * @param call - The call.
 * @param server - Server name for messages.
 * @throws {NotAcceptedError} The server refused the message itself.
 */
async function callTool(
  post: (message: object, timeoutMs: number) => Promise<Response>,
  call: LongCall,
  server: string,
): Promise<ToolAnswer> {
  let reply: RpcReply | null;
  try {
    const response = await post(
      {
        id: CALL_ID,
        method: 'tools/call',
        params: { name: call.tool, arguments: call.args },
      },
      call.timeoutMs,
    );
    if (response.status >= 400 && response.status < 500) {
      await response.body?.cancel();
      throw new NotAcceptedError(`HTTP ${response.status}`);
    }
    reply = response.ok ? await readReply(response, CALL_ID) : null;
  } catch (error) {
    if (error instanceof NotAcceptedError) throw error;
    // The message may have arrived before the connection broke.
    throw noAnswerError(server);
  }
  if (!reply) throw noAnswerError(server);
  const content = reply.result?.content;
  const text: unknown = Array.isArray(content) ? content[0]?.text : undefined;
  let body: Record<string, unknown> | undefined;
  try {
    body = JSON.parse(String(text)) as Record<string, unknown>;
  } catch {
    // Not from a Grow tool: the MCP server refused the call (below).
  }
  const error = body?.error as Record<string, unknown> | undefined;
  const refusal = reply.error ?? reply.result?.isError;
  if (!error && (refusal || !body || !('data' in body)))
    throw new CliError(
      String(reply.error?.message ?? text ?? 'Unexpected answer of the server'),
      'mcp_error',
      EXIT_CODES.remote,
    );
  const traceId = error?.traceId ?? body?.traceId;
  return {
    data: body?.data,
    error,
    status: typeof error?.status === 'number' ? error.status : 502,
    traceId: typeof traceId === 'string' ? traceId : undefined,
  };
}

/**
 * Reads the answer to one request from a JSON body or an event stream.
 *
 * @param response - Answer of the MCP server.
 * @param id - Request id.
 * @returns The answer, or null when the body ended without one.
 */
async function readReply(
  response: Response,
  id: number,
): Promise<RpcReply | null> {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    const body = (await readBody(response)) as RpcReply | null;
    return body && typeof body === 'object' && body.id === id ? body : null;
  }
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return null;
    for (const event of parser.push(
      decoder.decode(chunk.value, { stream: true }),
    )) {
      const message = JSON.parse(event.data) as RpcReply;
      if (message.id !== id) continue;
      await reader.cancel();
      return message;
    }
  }
}
