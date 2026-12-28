/**
 * Server-sent events client for the harness event stream
 * (`GET /api/v1/platform/harness/events`): a small spec-compliant parser, one
 * connection attempt with bearer auth and an idle watchdog, and a reconnect
 * loop with jittered backoff that lasts as long as Grow cannot be reached and
 * reports when only the stream is not available, so callers can fall back to
 * the long-poll.
 */
import { CliError, EXIT_CODES, errorFacts } from '../errors.js';
import {
  clientHeaders,
  httpError,
  traceIdOf,
  readBody,
  type Query,
  type TokenProvider,
} from '../http.js';
import { PLATFORM_API_BASE_PATH } from '../constants.js';
import { redactSecrets } from '../redact.js';
import { ConnectionMonitor, isOutage, reconnectDelay } from './connection.js';
import {
  HARNESS_EVENT_STREAM,
  type HarnessEventSnapshot,
  type HarnessEventStreamReady,
  type HarnessStreamLeaseEvent,
  type HarnessStreamRunEvent,
} from '../wire-types.js';

/** One dispatched server-sent event. */
export interface SseMessage {
  event: string;
  data: string;
  id: string | null;
}

/** Incremental SSE parser (https://html.spec.whatwg.org/#event-stream-interpretation). */
export class SseParser {
  private buffer = '';
  private event = '';
  private data: string[] = [];
  private id: string | null = null;
  /** Last `retry:` value the server sent (ms). */
  retryMs: number | null = null;
  /** Last event id seen. */
  lastEventId: string | null = null;

  /**
   * Feeds text and returns the events it completed.
   *
   * @param chunk - Decoded text.
   */
  push(chunk: string): SseMessage[] {
    this.buffer += chunk;
    const out: SseMessage[] = [];
    for (;;) {
      const match = /\r\n|\r|\n/.exec(this.buffer);
      if (!match) break;
      // A lone \r at the very end may be the first half of \r\n.
      if (match[0] === '\r' && match.index === this.buffer.length - 1) break;
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      const message = this.line(line);
      if (message) out.push(message);
    }
    return out;
  }

  /**
   * Handles one line.
   *
   * @param line - Line without its terminator.
   */
  private line(line: string): SseMessage | null {
    if (line === '') {
      if (this.data.length === 0) {
        this.event = '';
        return null;
      }
      const message: SseMessage = {
        event: this.event || 'message',
        data: this.data.join('\n'),
        id: this.id,
      };
      this.event = '';
      this.data = [];
      return message;
    }
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') this.event = value;
    else if (field === 'data') this.data.push(value);
    else if (field === 'id' && !value.includes('\0')) {
      this.id = value;
      this.lastEventId = value;
    } else if (field === 'retry' && /^\d+$/.test(value))
      this.retryMs = Number(value);
    return null;
  }
}

/** Callbacks for the events of the harness stream. */
export interface HarnessStreamHandlers {
  onReady?(ready: HarnessEventStreamReady): void;
  onSnapshot?(snapshot: HarnessEventSnapshot): void;
  onLease?(event: HarnessStreamLeaseEvent): void;
  onRun?(event: HarnessStreamRunEvent): void;
}

/** How one connection ended. */
export type StreamEnd =
  /** The server said `bye` (rotation, token expiry): reconnect now. */
  | 'bye'
  /** The server closed without `bye`. */
  | 'eof'
  /** Nothing arrived for too long (no pings): reconnect. */
  | 'idle'
  /** The caller aborted. */
  | 'aborted'
  /** The Platform does not serve the stream (404/405/501): fall back. */
  | 'unsupported';

/** Dependencies of {@link HarnessEventStream}. */
export interface HarnessEventStreamOptions {
  apiUrl: string;
  fetch: typeof fetch;
  tokens: TokenProvider;
  /** Projects to subscribe to; null = every project the credential may use. */
  projectIds: string[] | null;
  /** Is told when Grow cannot be reached and when it is back. */
  monitor?: ConnectionMonitor;
  /**
   * Whether Grow answers a plain request. When it does and the stream still
   * fails, the stream is what does not work, not Grow. Without a probe every
   * failure counts against the stream.
   */
  probe?: () => Promise<boolean>;
  /** Diagnostics (never contains tokens). */
  log?: (line: string, traceId?: string) => void;
  /** No bytes for this long ends the connection (default 2 pings + 10 s). */
  idleMs?: number;
  /** Real-time sleep, abortable (injectable for tests). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Random source for backoff jitter. */
  random?: () => number;
}

/**
 * Abortable sleep.
 *
 * @param ms - Milliseconds.
 * @param signal - Abort signal.
 */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Waits for a promise, but not after an abort.
 *
 * @param work - Promise.
 * @param signal - Abort signal.
 * @param fallback - Result after an abort or a failure.
 */
function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal,
  fallback: T,
): Promise<T> {
  return new Promise((resolve) => {
    const stop = (): void => resolve(fallback);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    void work
      .catch(() => fallback)
      .then((value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      });
  });
}

/**
 * Parses an event payload, tolerating garbage.
 *
 * @param data - JSON text.
 */
function parseData(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

/** Client for the harness event stream. */
export class HarnessEventStream {
  private readonly idleMs: number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly random: () => number;
  /** Server-suggested reconnect delay (ms). */
  retryMs: number = HARNESS_EVENT_STREAM.retryMs;

  /**
   * @param options - Dependencies.
   */
  constructor(private readonly options: HarnessEventStreamOptions) {
    this.idleMs =
      options.idleMs ?? (HARNESS_EVENT_STREAM.pingSeconds * 2 + 10) * 1000;
    this.sleep = options.sleep ?? abortableSleep;
    this.random = options.random ?? Math.random;
  }

  /** Absolute stream URL. */
  url(): string {
    const url = new URL(
      `${this.options.apiUrl}${PLATFORM_API_BASE_PATH}/harness/events`,
    );
    const query: Query = {
      projectIds: this.options.projectIds?.length
        ? this.options.projectIds.join(',')
        : undefined,
    };
    for (const [key, value] of Object.entries(query))
      if (value !== undefined && value !== null)
        url.searchParams.set(key, String(value));
    return url.toString();
  }

  /**
   * Opens the stream (refreshing the token once after a 401).
   *
   * @param signal - Abort signal of this connection.
   * @returns The response, or null when the stream is not served.
   */
  private async open(signal: AbortSignal): Promise<Response | null> {
    let token = await this.options.tokens.getToken();
    for (let attempt = 0; attempt < 2; attempt++) {
      let response: Response;
      try {
        response = await this.options.fetch(this.url(), {
          method: 'GET',
          headers: {
            accept: 'text/event-stream',
            'cache-control': 'no-cache',
            authorization: `Bearer ${token}`,
            ...clientHeaders(),
          },
          redirect: 'manual',
          signal,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        throw new CliError(
          `Cannot reach ${this.options.apiUrl}: ${redactSecrets((error as Error)?.message ?? 'network error')}`,
          'network_error',
          EXIT_CODES.remote,
        );
      }
      if (response.status === 401 && attempt === 0) {
        const fresh = await this.options.tokens.refreshAfterUnauthorized();
        if (fresh) {
          await response.body?.cancel().catch(() => undefined);
          token = fresh;
          continue;
        }
      }
      if (response.status >= 300) {
        const error = httpError(
          response.status,
          await readBody(response).catch(() => null),
          response.headers.get('retry-after'),
          traceIdOf(response),
        );
        // A 404 that does not come from the Platform may be a proxy whose
        // server restarts: run() decides.
        if (
          [405, 501].includes(response.status) ||
          (response.status === 404 && !isOutage(error))
        )
          return null;
        throw error;
      }
      if (!response.body) return null;
      return response;
    }
    /* c8 ignore next */
    throw new CliError('Unauthorized', 'not_authenticated', EXIT_CODES.auth);
  }

  /**
   * One connection: opens the stream and dispatches events until it ends.
   *
   * @param handlers - Event callbacks.
   * @param signal - Abort signal (stops the connection).
   */
  async connectOnce(
    handlers: HarnessStreamHandlers,
    signal: AbortSignal,
  ): Promise<StreamEnd> {
    const local = new AbortController();
    const stop = (): void => local.abort();
    signal.addEventListener('abort', stop, { once: true });
    let idle = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const arm = (): void => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        idle = true;
        local.abort();
      }, this.idleMs);
    };
    try {
      arm();
      const response = await this.open(local.signal);
      if (!response) return 'unsupported';
      const parser = new SseParser();
      const decoder = new TextDecoder();
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      const cancel = (): void => {
        void reader.cancel().catch(() => undefined);
      };
      local.signal.addEventListener('abort', cancel, { once: true });
      for (;;) {
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try {
          chunk = await reader.read();
        } catch {
          break;
        }
        if (chunk.done) break;
        arm();
        for (const message of parser.push(
          decoder.decode(chunk.value, { stream: true }),
        )) {
          if (parser.retryMs !== null) this.retryMs = parser.retryMs;
          if (message.event === 'bye') {
            cancel();
            return 'bye';
          }
          this.dispatch(message, handlers);
        }
        if (local.signal.aborted) break;
      }
      if (signal.aborted) return 'aborted';
      return idle ? 'idle' : 'eof';
    } catch (error) {
      if (signal.aborted) return 'aborted';
      if (idle) return 'idle';
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }

  /**
   * Calls the handler of one event.
   *
   * @param message - Parsed event.
   * @param handlers - Callbacks.
   */
  private dispatch(message: SseMessage, handlers: HarnessStreamHandlers): void {
    const data = parseData(message.data);
    if (!data || typeof data !== 'object') return;
    switch (message.event) {
      case 'ready':
        handlers.onReady?.(data as HarnessEventStreamReady);
        break;
      case 'snapshot':
        handlers.onSnapshot?.(data as HarnessEventSnapshot);
        break;
      case 'lease':
        handlers.onLease?.(data as HarnessStreamLeaseEvent);
        break;
      case 'run':
        handlers.onRun?.(data as HarnessStreamRunEvent);
        break;
      default:
        break;
    }
  }

  /**
   * Keeps the stream open until aborted: reconnects with growing, jittered
   * pauses (1 s doubling to 30 s) for as long as Grow cannot be reached, and
   * immediately after `bye` (refreshing the token first). Every new connection
   * starts with a snapshot, so work opened in between is not missed.
   *
   * @param handlers - Event callbacks.
   * @param signal - Abort signal.
   * @param maxFailures - Failures in a row before giving up on the stream
   *   while Grow itself answers (default 3).
   * @returns `'unsupported'` when only the stream is not available.
   * @throws {CliError} Refused: signed out, blocked or no rights.
   */
  async run(
    handlers: HarnessStreamHandlers,
    signal: AbortSignal,
    maxFailures = 3,
  ): Promise<'aborted' | 'unsupported'> {
    const { monitor, probe, tokens } = this.options;
    /** Connections in a row without `ready`. */
    let attempts = 0;
    /** Those of them that failed although Grow answers. */
    let failures = 0;
    let served = false;
    while (!signal.aborted) {
      let ready = false;
      let end: StreamEnd;
      let failure: unknown;
      const onReady = (): void => {
        ready = served = true;
        attempts = failures = 0;
        monitor?.answered();
      };
      try {
        end = await this.connectOnce(
          {
            ...handlers,
            onReady: (value) => {
              onReady();
              handlers.onReady?.(value);
            },
            onSnapshot: (value) => {
              onReady();
              handlers.onSnapshot?.(value);
            },
          },
          signal,
        );
      } catch (error) {
        const cli = error instanceof CliError ? error : null;
        // Blocked access or a revoked login will not heal by reconnecting.
        if (
          cli &&
          (cli.exitCode === EXIT_CODES.auth ||
            cli.exitCode === EXIT_CODES.blocked ||
            cli.status === 403)
        )
          throw error;
        // Any other refusal: the long-poll gives the answer to show. A stream
        // that was never there is an older server, not one that restarts.
        if (cli && (!isOutage(cli) || (cli.status === 404 && !served)))
          return 'unsupported';
        failure = error;
        end = 'eof';
      }
      if (end === 'aborted') return 'aborted';
      if (end === 'unsupported') return 'unsupported';
      if (end === 'bye' && ready) {
        // Rotation: make sure the next connection has a fresh token.
        await tokens.getToken().catch(() => undefined);
        continue;
      }
      if (ready) {
        const pause = Math.max(1000, this.retryMs);
        await this.sleep(
          Math.round(pause * (0.5 + this.random() * 0.5)),
          signal,
        );
        continue;
      }
      // Not a failure of the connection (for example an unreadable file).
      const local = failure !== undefined && !(failure instanceof CliError);
      failure ??= new Error('the connection ended at once');
      const reachable =
        local || !probe || (await untilAborted(probe(), signal, false));
      if (signal.aborted) return 'aborted';
      if (reachable) {
        failures += 1;
        const facts = errorFacts(failure);
        this.options.log?.(`event stream: ${facts.message}`, facts.traceId);
      } else monitor?.failed(failure);
      if (failures >= maxFailures) return 'unsupported';
      await this.sleep(reconnectDelay(attempts, this.random, failure), signal);
      attempts += 1;
    }
    return 'aborted';
  }
}
