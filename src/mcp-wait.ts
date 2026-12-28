/**
 * Answers for `growcodes mcp` when the connection to Grow breaks before the
 * server answered, for example because Grow restarts for a new version
 * (GRO-3389). The SDK transport stays silent when an event stream ends
 * without the answer, so the harness would wait for it until its own timeout,
 * and a listening agent would stop listening.
 */
import { CliError } from './errors.js';
import { isOutage } from './listen/connection.js';
import { SseParser } from './listen/sse.js';
import type { JsonRpcMessage } from './mcp-proxy.js';

/** Pause before a lost wait is answered, so an agent does not call too often. */
export const LOST_WAIT_PAUSE_MS = 15_000;

/** Why a wait was cut off. */
const LOST =
  'The connection to Grow was lost, most likely because Grow restarts for a new version.';

/**
 * Tools an agent calls in a loop to wait: what it reads when a wait was cut
 * off. Calling them again does no harm.
 */
const WAIT_TOOLS = new Map<unknown, { data: object; again: string }>([
  [
    'grow_wait_for_work',
    {
      data: { leases: [] },
      again: `${LOST} This is not a failure and no work is lost. Call grow_wait_for_work again now and keep listening; repeat it while Grow is away. Do not end listening and do not ask the user.`,
    },
  ],
  [
    'grow_get_owner_answers',
    {
      // No question list and no count: nobody knows them now.
      data: {},
      again: `${LOST} This is not an answer and not a failure: your questions stay open for the project owner. Call grow_get_owner_answers again now; repeat it while Grow is away. Until the answer is there do not guess, do not submit the job, do not end your turn and do not ask in your own chat.`,
    },
  ],
]);

/**
 * Name of the tool a JSON-RPC message calls.
 *
 * @param message - JSON-RPC message.
 */
function toolOf(message: JsonRpcMessage): unknown {
  return message.method === 'tools/call'
    ? (message.params as { name?: unknown } | undefined)?.name
    : undefined;
}

/**
 * Answer to a wait that was cut off: an empty wait and what to do next.
 *
 * @param message - Request of the harness.
 * @returns The answer, or null when the message is not such a wait.
 */
export function lostWaitReply(message: JsonRpcMessage): JsonRpcMessage | null {
  const tool = WAIT_TOOLS.get(toolOf(message));
  if (!tool || message.id === undefined) return null;
  const data = { ...tool.data, timedOut: true, connected: false };
  return {
    jsonrpc: '2.0',
    id: message.id,
    result: {
      content: [
        { type: 'text', text: JSON.stringify({ data }) },
        { type: 'text', text: tool.again },
      ],
    },
  };
}

/**
 * Whether a message could not be delivered because Grow is away (not refused).
 *
 * @param error - Failure of the remote transport.
 */
export function isLostConnection(error: unknown): boolean {
  if (error instanceof CliError) return isOutage(error);
  // HTTP status in an error of the SDK transport. 404: the session ended with
  // the old server and the new one could not open another yet.
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'number')
    return code >= 500 || code === 429 || code === 404;
  return true;
}

/**
 * fetch wrapper that ends an event stream without the answer to its request
 * with an answer of its own.
 *
 * @param baseFetch - Underlying fetch.
 */
export function answeredFetch(baseFetch: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await baseFetch(input, init);
    const request = requestOf(init);
    if (
      !request ||
      !response.ok ||
      !response.body ||
      !response.headers.get('content-type')?.includes('text/event-stream')
    )
      return response;
    return new Response(
      withAnswer(response.body, request, init?.signal ?? null),
      { status: response.status, headers: response.headers },
    );
  }) as typeof fetch;
}

/**
 * The request in a POST body, or null (notification, other method).
 *
 * @param init - Fetch options of the SDK transport.
 */
function requestOf(init?: RequestInit): JsonRpcMessage | null {
  if (init?.method !== 'POST' || typeof init.body !== 'string') return null;
  try {
    const message = JSON.parse(init.body) as JsonRpcMessage | null;
    return message?.method && message.id !== undefined ? message : null;
  } catch {
    return null;
  }
}

/**
 * Passes an event stream on and adds an answer when it ends without one.
 *
 * @param body - Event stream of the server.
 * @param request - Request it belongs to.
 * @param signal - Aborted when the bridge closes.
 */
function withAnswer(
  body: ReadableStream<Uint8Array>,
  request: JsonRpcMessage,
  signal: AbortSignal | null,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const parser = new SseParser();
  const decoder = new TextDecoder();
  let answered = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await reader.read().catch(() => null);
      if (chunk?.value) {
        for (const event of parser.push(
          decoder.decode(chunk.value, { stream: true }),
        ))
          answered ||= isAnswer(event.data, request.id);
        controller.enqueue(chunk.value);
        return;
      }
      if (!answered && !signal?.aborted) {
        // The empty line ends an event that was cut off in the middle.
        const reply = lostWaitReply(request) ?? noAnswerReply(request);
        controller.enqueue(
          new TextEncoder().encode(`\n\ndata: ${JSON.stringify(reply)}\n\n`),
        );
      }
      controller.close();
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

/**
 * Whether an event is the answer to a request.
 *
 * @param data - Event data.
 * @param id - Request id.
 */
function isAnswer(data: string, id: unknown): boolean {
  try {
    const message = JSON.parse(data) as JsonRpcMessage;
    return message.id === id && !('method' in message);
  } catch {
    return false;
  }
}

/**
 * Error for a request whose answer got lost: it may have run.
 *
 * @param request - Request of the harness.
 */
function noAnswerReply(request: JsonRpcMessage): JsonRpcMessage {
  return {
    jsonrpc: '2.0',
    id: request.id,
    error: {
      code: -32000,
      message:
        'The connection to Grow broke before the answer came. The call may still run there. Check its effect before you repeat it.',
    },
  };
}
