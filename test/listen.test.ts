/**
 * `growcodes listen`: SSE parsing and the stream client against a real local
 * SSE server, the scheduler (batch claims within the concurrency, lost-lease
 * kill, fail on exit without submit, graceful and hard stop, long-poll
 * fallback), the agent command lines, and the command end to end.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { describeListenEvent, statusLine } from '../src/commands/listen.js';
import { parseSubtasks } from '../src/commands/workflow.js';
import { CliError } from '../src/errors.js';
import {
  buildAgentPlan,
  extractFinalMessage,
  defaultAgentArgs,
  noQuestionToolArgs,
  splitArgs,
  buildLeasePrompt,
  tailBuffer,
  tomlArray,
  tomlString,
  type AgentPlan,
  type AgentProcess,
  type AgentSpawner,
} from '../src/listen/agents.js';
import {
  answersSection,
  endsWithQuestion,
} from '../src/listen/owner-questions.js';
import {
  Listener,
  MAX_ANSWER_RESTARTS,
  regularSlotCap,
  type ListenApi,
  type LeaseEventSource,
  type ListenerOptions,
} from '../src/listen/scheduler.js';
import {
  HarnessEventStream,
  SseParser,
  type HarnessStreamHandlers,
} from '../src/listen/sse.js';
import { main } from '../src/main.js';
import type {
  HarnessNodeLease,
  HarnessOwnerQuestion,
} from '../src/wire-types.js';
import {
  API,
  BASE,
  json,
  makeRuntime,
  route,
  tempDir,
  type FakeOptions,
  type Route,
} from './helpers.js';

const P = 'proj-1';
const PERSONAL = 'grow_hpt_PERSONALSECRET123';

/** A lease as the Platform lists it. */
function lease(id: string, minute = 0, extra: Partial<HarnessNodeLease> = {}) {
  return {
    leaseId: id,
    projectId: P,
    userId: 'u1',
    workflowExecutionId: `run-${id}`,
    workflowId: 'wf',
    workflowName: 'Setup',
    nodeId: `n-${id}`,
    nodeLabel: `Node ${id}`,
    stepKey: 'design',
    parentLeaseId: null,
    runtime: 'agent' as const,
    status: 'claimable' as const,
    attempt: 1,
    holder: null,
    claimedAt: null,
    lastHeartbeatAt: null,
    expiresAt: null,
    createdAt: `2026-12-08T10:${String(minute).padStart(2, '0')}:00Z`,
    updatedAt: '2026-12-08T10:00:00Z',
    lastErrors: null,
    ...extra,
  } satisfies HarnessNodeLease;
}

/** A question to the project owner; `answer` answers it with own words. */
function ownerQuestion(
  id: string,
  answer: string | null = null,
  extra: Partial<HarnessOwnerQuestion> = {},
): HarnessOwnerQuestion {
  return {
    questionId: id,
    mine: true,
    kind: 'decision',
    status: answer === null ? 'open' : 'answered',
    question: `Which ${id}?`,
    reason: 'The data model depends on it',
    options: [],
    recommendedOptionId: null,
    recommendationReason: null,
    answer:
      answer === null
        ? null
        : {
            optionId: null,
            optionLabel: null,
            text: answer,
            answeredAt: `2026-12-28T10:00:00.${id.length}Z`,
          },
    askedAt: '2026-12-28T09:00:00Z',
    ...extra,
  };
}

/** Waits until a condition holds (real time). */
async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Fake agent process controlled by the test. */
interface FakeProc extends AgentProcess {
  plan: AgentPlan;
  exit(code: number | null): void;
  killed: boolean;
}

/** Spawner recording every start. */
function fakeSpawner(stderr = ''): AgentSpawner & {
  procs: FakeProc[];
  maxRunning: number;
} {
  const procs: FakeProc[] = [];
  let running = 0;
  const spawner = {
    procs,
    maxRunning: 0,
    spawn(plan: AgentPlan): AgentProcess {
      let resolve!: (v: { code: number | null }) => void;
      const exited = new Promise<{ code: number | null }>((r) => (resolve = r));
      running += 1;
      spawner.maxRunning = Math.max(spawner.maxRunning, running);
      let done = false;
      const proc: FakeProc = {
        plan,
        pid: 1000 + procs.length,
        exited,
        killed: false,
        stderrTail: () => stderr,
        exit(code) {
          if (done) return;
          done = true;
          running -= 1;
          resolve({ code });
        },
        kill() {
          proc.killed = true;
          proc.exit(null);
        },
      };
      procs.push(proc);
      return proc;
    },
  };
  return spawner;
}

/** Fake Platform API for the scheduler. */
function fakeApi(state: {
  claimable: HarnessNodeLease[];
  /** `requestedEffort` by lease id; `'fail'` makes the instructions request fail. */
  efforts?: Record<string, unknown>;
  accepted?: Set<string>;
  lost?: Map<string, string>;
  /** Simulates a server that ignores `max` and hands out every eligible lease. */
  overClaim?: boolean;
  /** Questions to the owner by lease id. */
  questions?: Record<string, HarnessOwnerQuestion[]>;
  /** A server from before the questions (no routes, no fields). */
  oldServer?: boolean;
}) {
  /** Whether a lease has an open question. */
  const isOpen = (id: string): boolean =>
    (state.questions?.[id] ?? []).some((q) => q.status === 'open');
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const api: ListenApi = {
    async request<T>(
      method: string,
      p: string,
      options: { body?: unknown; query?: Record<string, unknown> } = {},
    ): Promise<T> {
      calls.push({ method, path: p, body: options.body });
      if (p.endsWith('/claim-batch')) {
        const req = options.body as {
          max: number;
          leaseIds?: string[];
          includeSubtasks?: boolean;
        };
        const eligible = state.claimable.filter(
          (l) =>
            (!req.leaseIds || req.leaseIds.includes(l.leaseId)) &&
            (req.includeSubtasks !== false || !l.parentLeaseId),
        );
        const taken = state.overClaim ? eligible : eligible.slice(0, req.max);
        state.claimable = state.claimable.filter((l) => !taken.includes(l));
        return {
          claimed: taken.map((l) => ({
            lease: { ...l, status: 'claimed' },
            heartbeatIntervalSeconds: 30,
          })),
          remaining: state.claimable.length,
        } as T;
      }
      if (p.endsWith('/instructions')) {
        const effort = state.efforts?.[p.split('/').at(-2) ?? ''];
        if (effort === 'fail') throw new Error('instructions not available');
        return {
          leaseId: 'x',
          userPrompt: 'Do it',
          ...(effort === undefined ? {} : { requestedEffort: effort }),
        } as T;
      }
      if (p.endsWith('/questions/wait')) {
        if (state.oldServer)
          throw new CliError('Not found', 'platform_api_not_found', 1, {
            status: 404,
          });
        const questions = state.questions?.[p.split('/').at(-3) ?? ''] ?? [];
        return {
          questions,
          openCount: questions.filter((q) => q.status === 'open').length,
          timedOut: false,
        } as T;
      }
      if (p.endsWith('/submit')) {
        const id = p.split('/').at(-2) ?? '';
        if (isOpen(id))
          throw new CliError('Wait for the answer', 'owner_answer_pending', 1, {
            status: 409,
          });
        return { accepted: true } as T;
      }
      if (p.endsWith('/heartbeat-batch')) {
        const ids = (options.body as { leaseIds: string[] }).leaseIds;
        const lost = ids
          .filter((id) => state.accepted?.has(id) || state.lost?.has(id))
          .map((id) => ({
            leaseId: id,
            status: state.accepted?.has(id) ? 'accepted' : state.lost?.get(id),
          }));
        return {
          ok: ids.filter((id) => !lost.some((l) => l.leaseId === id)),
          lost,
          ...(state.oldServer ? {} : { waitingForOwner: ids.filter(isOpen) }),
        } as T;
      }
      if (p.endsWith('/wait')) {
        const leases = state.claimable.slice();
        return {
          leases,
          timedOut: leases.length === 0,
          activeRuns: 1,
          waitingForHarness: 1,
        } as T;
      }
      return {} as T;
    },
  };
  return { api, calls };
}

/** Event source that delivers a snapshot and then waits for abort. */
function snapshotSource(
  leases: HarnessNodeLease[],
): LeaseEventSource & { handlers: HarnessStreamHandlers | null } {
  const source = {
    handlers: null as HarnessStreamHandlers | null,
    async run(handlers: HarnessStreamHandlers, signal: AbortSignal) {
      source.handlers = handlers;
      handlers.onReady?.({
        connectionId: 'c',
        projectIds: [P],
        serverTime: '',
      });
      handlers.onSnapshot?.({ leases });
      await new Promise<void>((r) =>
        signal.aborted ? r() : signal.addEventListener('abort', () => r()),
      );
      return 'aborted' as const;
    },
  };
  return source;
}

/**
 * The fake process of a lease (agents start in any order).
 *
 * @param procs - Started processes.
 * @param id - Lease id.
 */
function procOf(procs: FakeProc[], id: string): FakeProc {
  const proc = procs.find((p) => p.plan.env.GROW_LEASE_ID === id);
  if (!proc) throw new Error(`no agent for ${id}`);
  return proc;
}

/** Builds a listener with fakes. */
function makeListener(
  over: Partial<ListenerOptions> & Pick<ListenerOptions, 'api' | 'spawner'>,
) {
  const events: Array<{ name: string; data: Record<string, unknown> }> = [];
  const heartbeats: number[] = [];
  const listener = new Listener({
    events: null,
    projectIds: [P],
    listProjects: async () => [P],
    concurrency: 3,
    agent: 'custom',
    exec: 'my-agent',
    workdir: tempDir('growcodes-listen-'),
    once: false,
    mcp: { command: '/usr/bin/node', args: ['/opt/growcodes.js', 'mcp'] },
    childEnv: { PATH: '/usr/bin' },
    apiUrl: API,
    mcpUrl: 'https://mcp.test.grow.codes/mcp',
    reporter: {
      event: (name, data) => events.push({ name, data }),
      status: () => undefined,
    },
    sessionHeartbeat: async (busy) => {
      heartbeats.push(busy);
    },
    sleep: (ms, signal) =>
      new Promise((r) => {
        const t = setTimeout(r, Math.min(ms, 20));
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          r();
        });
      }),
    timing: { claimDebounceMs: 1, pollSeconds: 1, pollRounds: 2 },
    ...over,
  });
  return { listener, events, heartbeats };
}

describe('SseParser', () => {
  it('parses events split across chunks, CRLF, comments, multi-line data, id and retry', () => {
    const parser = new SseParser();
    expect(parser.push('retry: 3000\r\n: ping\r\nevent: rea')).toEqual([]);
    expect(parser.push('dy\r\ndata: {"a":\r\ndata: 1}\r\nid: 7\r\n\r')).toEqual(
      [],
    );
    const [ready] = parser.push('\n');
    expect(ready).toEqual({ event: 'ready', data: '{"a":\n1}', id: '7' });
    expect(parser.retryMs).toBe(3000);
    expect(parser.push('data: x\n\n')).toEqual([
      { event: 'message', data: 'x', id: '7' },
    ]);
    // A comment-only block dispatches nothing.
    expect(parser.push(': keep-alive\n\n')).toEqual([]);
  });
});

describe('HarnessEventStream against a local SSE server', () => {
  let server: http.Server | null = null;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = null;
  });

  /** Starts a server; returns its origin. */
  async function serve(
    handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  ): Promise<string> {
    server = http.createServer(handler);
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  }

  it('sends auth and project filter, dispatches ready/snapshot/lease/run, ends on bye', async () => {
    const seen: http.IncomingHttpHeaders[] = [];
    let url = '';
    const origin = await serve((req, res) => {
      seen.push(req.headers);
      url = req.url ?? '';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('retry: 1500\n\n');
      res.write(
        `event: ready\ndata: ${JSON.stringify({ connectionId: 'c1', projectIds: [P], serverTime: 'now' })}\n\n`,
      );
      res.write(
        `event: snapshot\ndata: ${JSON.stringify({ leases: [lease('a')] })}\n\n`,
      );
      res.write(': ping\n\n');
      res.write(
        `event: lease\ndata: ${JSON.stringify({ type: 'lease.claimable', at: 'now', projectId: P, lease: { ...lease('b'), mine: false } })}\n\n`,
      );
      res.write(
        `event: run\ndata: ${JSON.stringify({ type: 'run.stopped', at: 'now', projectId: P, executionId: 'e', status: 'cancelled' })}\n\n`,
      );
      res.write('event: bye\ndata: {"reconnect":true}\n\n');
    });
    const got: string[] = [];
    const stream = new HarnessEventStream({
      apiUrl: origin,
      fetch: globalThis.fetch,
      tokens: {
        getToken: async () => PERSONAL,
        refreshAfterUnauthorized: async () => null,
      },
      projectIds: [P, 'proj-2'],
    });
    const end = await stream.connectOnce(
      {
        onReady: (r) => got.push(`ready:${r.connectionId}`),
        onSnapshot: (s) => got.push(`snapshot:${s.leases.length}`),
        onLease: (e) => got.push(`lease:${e.lease.leaseId}:${e.lease.mine}`),
        onRun: (e) => got.push(`run:${e.type}`),
      },
      new AbortController().signal,
    );
    expect(end).toBe('bye');
    expect(got).toEqual([
      'ready:c1',
      'snapshot:1',
      'lease:b:false',
      'run:run.stopped',
    ]);
    expect(stream.retryMs).toBe(1500);
    expect(url).toBe(`${BASE}/harness/events?projectIds=proj-1%2Cproj-2`);
    expect(seen[0].authorization).toBe(`Bearer ${PERSONAL}`);
    expect(seen[0].accept).toBe('text/event-stream');
    expect(seen[0]['x-grow-client-kind']).toBe('cli');
  });

  it('refreshes once after a 401, reports 404 as unsupported, and ends an idle stream', async () => {
    let calls = 0;
    const origin = await serve((req, res) => {
      calls += 1;
      if (req.headers.authorization === 'Bearer grow_hat_OLD') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end('{"error":{"code":"invalid_token"}}');
        return;
      }
      if (req.url?.includes('missing')) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: ready\ndata: {}\n\n');
      // then silence: the idle watchdog must end it
    });
    let refreshed = 0;
    const tokens = {
      getToken: async () => 'grow_hat_OLD',
      refreshAfterUnauthorized: async () => {
        refreshed += 1;
        return 'grow_hat_NEW';
      },
    };
    const idle = new HarnessEventStream({
      apiUrl: origin,
      fetch: globalThis.fetch,
      tokens,
      projectIds: null,
      idleMs: 150,
    });
    expect(await idle.connectOnce({}, new AbortController().signal)).toBe(
      'idle',
    );
    expect(refreshed).toBe(1);
    expect(calls).toBe(2);
    const missing = new HarnessEventStream({
      apiUrl: origin,
      fetch: globalThis.fetch,
      tokens: { ...tokens, getToken: async () => 'grow_hat_NEW' },
      projectIds: ['missing'],
    });
    expect(await missing.run({}, new AbortController().signal)).toBe(
      'unsupported',
    );
  });

  it('gives up after 3 failed connections in a row (fallback) and stops on abort', async () => {
    const origin = await serve((_req, res) => {
      res.writeHead(503, { 'x-trace-id': 'a'.repeat(32) });
      res.end('busy');
    });
    const sleeps: number[] = [];
    const logged: unknown[] = [];
    const stream = new HarnessEventStream({
      apiUrl: origin,
      fetch: globalThis.fetch,
      tokens: {
        getToken: async () => PERSONAL,
        refreshAfterUnauthorized: async () => null,
      },
      projectIds: null,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 1,
      log: (line, traceId) => logged.push([line, traceId]),
    });
    expect(await stream.run({}, new AbortController().signal)).toBe(
      'unsupported',
    );
    expect(logged[0]).toEqual(['event stream: busy', 'a'.repeat(32)]);
    // Jittered exponential backoff: 1 s, 2 s before the third failure.
    expect(sleeps).toEqual([1000, 2000]);
    const aborted = new AbortController();
    aborted.abort();
    expect(await stream.run({}, aborted.signal)).toBe('aborted');
  });
});

describe('final message fallback', () => {
  it('reads the last codex agent_message and the claude result', () => {
    const codexLog = [
      '{"type":"thread.started"}',
      '{"type":"item.completed","item":{"id":"1","type":"agent_message","text":"draft"}}',
      'some stderr line',
      '{"type":"item.completed","item":{"id":"2","type":"agent_message","text":"{\\"ok\\":true}"}}',
      '{"type":"turn.completed"}',
    ].join('\n');
    expect(extractFinalMessage(codexLog)).toBe('{"ok":true}');
    const claudeLog =
      '{"type":"assistant"}\n{"type":"result","subtype":"success","result":"done"}\n';
    expect(extractFinalMessage(claudeLog)).toBe('done');
    expect(extractFinalMessage('no json here')).toBeNull();
  });
});

describe('agent command lines', () => {
  const mcp = {
    command: '/usr/bin/node',
    args: ['/opt/g/bin/growcodes.js', 'mcp'],
  };
  const common = {
    dir: '/w/L1',
    prompt: 'PROMPT',
    mcp,
    mcpConfigFile: '/w/L1/mcp.json',
    env: { GROW_LEASE_ID: 'L1' },
  };

  it('codex exec gets --json, the working dir, the Grow MCP proxy and the prompt on stdin', () => {
    const plan = buildAgentPlan('codex', { ...common, model: 'gpt-5' });
    expect(plan.command).toBe('codex');
    expect(plan.args).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-C',
      '/w/L1',
      '-c',
      "mcp_servers.grow.command='/usr/bin/node'",
      '-c',
      "mcp_servers.grow.args=['/opt/g/bin/growcodes.js', 'mcp']",
      '-c',
      "mcp_servers.grow.default_tools_approval_mode='approve'",
      '-c',
      "mcp_servers.grow.env_vars=['GROWCODES_CONFIG_DIR', 'GROWCODES_TOKEN_STORE', 'GROWCODES_TOKEN', 'GROWCODES_API_URL', 'GROWCODES_MCP_URL', 'GROWCODES_PROJECT', 'HOME', 'USERPROFILE', 'APPDATA', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']",
      '-s',
      'workspace-write',
      '-c',
      "approval_policy='never'",
      '-c',
      `projects={ '/w/L1' = { trust_level = "trusted" } }`,
      '-m',
      'gpt-5',
      '-',
    ]);
    expect(plan.stdin).toBe('PROMPT');
    expect(plan.shell).toBe(false);
  });

  it('--agent-args replaces the permission flags but keeps the Grow server and stdin prompt', () => {
    const codex = buildAgentPlan('codex', {
      ...common,
      agentArgs: splitArgs(`-s read-only -c "approval_policy='never'"`),
    });
    expect(codex.args).not.toContain('workspace-write');
    expect(codex.args.slice(-5)).toEqual([
      '-s',
      'read-only',
      '-c',
      "approval_policy='never'",
      '-',
    ]);
    expect(codex.args).toContain(
      "mcp_servers.grow.default_tools_approval_mode='approve'",
    );
    const claude = buildAgentPlan('claude', {
      ...common,
      agentArgs: ['--permission-mode', 'acceptEdits'],
    });
    expect(claude.args.slice(-2)).toEqual(['--permission-mode', 'acceptEdits']);
    expect(defaultAgentArgs('claude', '/w')).toContain('dontAsk');
    expect(splitArgs(`a "b c" 'd e' f\\ g`)).toEqual([
      'a',
      'b c',
      'd e',
      'f g',
    ]);
    expect(() => splitArgs('"open')).toThrow(/quote/);
  });

  it('claude -p streams JSON with only the Grow MCP server and its tools allowed', () => {
    const plan = buildAgentPlan('claude', common);
    expect(plan.command).toBe('claude');
    expect(plan.args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--disallowedTools',
      'AskUserQuestion',
      '--mcp-config',
      '/w/L1/mcp.json',
      '--strict-mcp-config',
      '--allowedTools',
      'mcp__grow__*',
      'Read(./**)',
      'Edit(./**)',
      'Write(./**)',
      '--permission-mode',
      'dontAsk',
    ]);
  });

  it("switches Claude Code's question tool off, also with --agent-args, and never twice", () => {
    const off = ['--disallowedTools', 'AskUserQuestion'];
    const args = buildAgentPlan('claude', {
      ...common,
      agentArgs: ['--allowedTools', 'mcp__grow__*'],
    }).args;
    expect(args.join(' ')).toContain(off.join(' '));
    expect(noQuestionToolArgs(['--disallowedTools', 'Bash'])).toEqual(off);
    expect(noQuestionToolArgs(['--allowedTools', 'AskUserQuestion'])).toEqual(
      off,
    );
    for (const own of [
      '--disallowedTools Bash AskUserQuestion',
      '--disallowed-tools=Bash,AskUserQuestion',
    ])
      expect(noQuestionToolArgs(own.split(' '))).toEqual([]);
    expect(buildAgentPlan('codex', common).args.join(' ')).not.toContain(
      'AskUserQuestion',
    );
  });

  it('custom runs the command line through the shell with the prompt on stdin', () => {
    const plan = buildAgentPlan('custom', {
      ...common,
      exec: './agent.sh --x',
    });
    expect(plan).toMatchObject({
      command: './agent.sh --x',
      args: [],
      shell: true,
      stdin: 'PROMPT',
    });
    expect(() => buildAgentPlan('custom', common)).toThrow(/--exec/);
  });

  it('quotes TOML values (Windows paths, quotes) and keeps a redacted stderr tail', () => {
    expect(tomlString('C:\\Program Files\\node.exe')).toBe(
      "'C:\\Program Files\\node.exe'",
    );
    expect(tomlString("it's")).toBe('"it\'s"');
    expect(tomlArray(['a', 'b'])).toBe("['a', 'b']");
    const tail = tailBuffer(16);
    tail.push('x'.repeat(100));
    tail.push(`token ${PERSONAL}`);
    expect(tail.text()).not.toContain('PERSONALSECRET');
    expect(tail.text().length).toBeLessThanOrEqual(16);
  });

  it('the prompt names the lease, forbids claiming, and offers sub-tasks for swarm work', () => {
    const text = buildLeasePrompt(
      lease('L9', 0, { runtime: 'opencode' }),
      '/w/L9/instructions.json',
    );
    expect(text).toContain('`L9`');
    expect(text).toContain('do NOT claim it');
    expect(text).toContain('grow_get_node_instructions');
    expect(text).toContain('grow_submit_node_output');
    expect(text).toContain('grow_create_subtasks');
    expect(text).toContain('grow_list_subtasks');
    expect(text).toContain('instructions.json');
    expect(text).toMatch(/Never use computer use/);
  });

  it('lets a job restart, stop and start the development stack without an approval', () => {
    const text = buildLeasePrompt(lease('L9'), null).replace(/\s+/g, ' ');
    expect(text).toContain(
      'This is a development stack: restart, stop or start it and install packages when the job needs it.',
    );
    expect(text).toContain('After a stop, start it again.');
    expect(text).toContain('Restarts and installs need no approval.');
    expect(text).toContain(
      'Never delete data or volumes without an approval of the owner through `grow_ask_owner`.',
    );
    expect(text).toMatch(/Never publish/);
  });

  it('keeps stopping the stack with the parent job: a sub-task names the service instead', () => {
    const text = buildLeasePrompt(
      lease('S1', 0, { parentLeaseId: 'L9' }),
      null,
    ).replace(/\s+/g, ' ');
    expect(text).toContain('the parent job does it');
    expect(text).toContain('never stop the stack');
    expect(text).toContain('Restarts and installs need no approval.');
    expect(text).toContain(
      'Never delete data or volumes without an approval of the owner through `grow_ask_owner`.',
    );
    expect(text).not.toContain('restart, stop or start it and install');
  });
});

describe('questions to the project owner', () => {
  it('finds a question at the end of a message, not in headings, code or results', () => {
    for (const text of [
      'Which database should I use?',
      'I need to know:\n\n**Should the shop be public?**',
      'Which one?\n\n1. Postgres\n2. MySQL',
      'Two ways are possible.\n- A\n- B\nPlease choose one.',
      'I am waiting for your approval.',
      'کدام پایگاه داده؟',
    ])
      expect(endsWithQuestion(text), text).toBe(true);
    for (const text of [
      '',
      'Done. All 12 tests pass.',
      '# FAQ\n\n## What does it do?\n- It sells books',
      'Why Postgres? Because the data is relational.',
      'The query:\n```sql\nselect 1 where a = ?\n```',
    ])
      expect(endsWithQuestion(text), text).toBe(false);
  });

  it('writes answers and earlier decisions into the prompt', () => {
    expect(answersSection([ownerQuestion('a')])).toEqual([]);
    const text = buildLeasePrompt(lease('L9'), null, [
      ownerQuestion('db', 'Postgres\nplease', { mine: false }),
      ownerQuestion('drop', null, {
        kind: 'approval',
        status: 'answered',
        answer: {
          optionId: 'refuse',
          optionLabel: 'Refuse',
          text: 'keep it',
          answeredAt: 't',
        },
      }),
    ]);
    expect(text).toContain(
      '- Question (from another job of this step): Which db?\n  Answer: Postgres / please',
    );
    expect(text).toContain(
      '- Approval: Which drop?\n  Answer: Refuse (refuse). Note: keep it',
    );
  });

  it('the prompt sends every question and approval to grow_ask_owner', () => {
    const text = buildLeasePrompt(lease('L9'), null).replace(/\s+/g, ' ');
    expect(text).toContain('Nobody reads your chat.');
    expect(text).toContain('never end with a question');
    expect(text).toContain('call `grow_get_owner_answers` again and again');
    expect(text).toContain('Never guess and never submit without it.');
    expect(text).toContain('only after the owner approved it');
    expect(text).not.toContain('nobody can answer');
    expect(text).not.toContain('This job goes on');
  });

  /** Ends an agent with a last message in its log. */
  function finish(proc: FakeProc, message: string, extra = ''): void {
    fs.appendFileSync(
      path.join(proc.plan.cwd, 'agent.log'),
      `${extra}${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: message } })}\n`,
    );
    proc.exit(0);
  }

  /** A listener with codex agents, fast heartbeats and these leases. */
  function start(
    leases: HarnessNodeLease[],
    more: Partial<Parameters<typeof fakeApi>[0]> = {},
    over: Partial<ListenerOptions> = {},
  ) {
    const state = {
      claimable: leases.slice(),
      accepted: new Set<string>(),
      questions: {} as Record<string, HarnessOwnerQuestion[]>,
      ...more,
    };
    const { api, calls } = fakeApi(state);
    const spawner = fakeSpawner();
    const made = makeListener({
      api,
      spawner,
      agent: 'codex',
      exec: undefined,
      once: true,
      events: snapshotSource(leases),
      timing: {
        claimDebounceMs: 1,
        tickMs: 5,
        heartbeatMs: 10,
        ownerPollMs: 10,
      },
      ...over,
    });
    /** Paths called that end like this. */
    const called = (end: string) => calls.filter((c) => c.path.endsWith(end));
    return {
      ...made,
      state,
      spawner,
      calls,
      called,
      names: () => made.events.map((e) => e.name),
      running: made.listener.run(),
    };
  }

  it('starts the agent again with the answer when it ended with an open question', async () => {
    const t = start([lease('A')]);
    await until(() => t.spawner.procs.length === 1);
    t.state.questions.A = [ownerQuestion('db')];
    finish(t.spawner.procs[0], 'I asked the owner and wait.');
    await until(() => t.listener.state().waitingForOwner === 1);
    expect(t.listener.state().busy).toBe(0);
    const beats = t.called('/heartbeat-batch').length;
    await until(() => t.called('/heartbeat-batch').length > beats + 2);
    expect(t.spawner.procs).toHaveLength(1);
    t.state.questions.A = [ownerQuestion('db', 'Postgres')];
    await until(() => t.spawner.procs.length === 2);
    expect(t.listener.state()).toMatchObject({ busy: 1, waitingForOwner: 0 });
    const prompt = t.spawner.procs[1].plan.stdin;
    expect(prompt).toContain('- Question: Which db?\n  Answer: Postgres');
    expect(prompt).toContain('## This job goes on');
    expect(prompt).toContain('> I asked the owner and wait.');
    // The answer is known now: a useful last message is submitted.
    finish(t.spawner.procs[1], 'All done with Postgres.');
    expect(await t.running).toMatchObject({ accepted: 1, claimed: 1 });
    expect(t.called('/submit').map((c) => c.body)).toEqual([
      { output: 'All done with Postgres.' },
    ]);
    expect(t.spawner.procs).toHaveLength(2);
    expect(t.names()).toEqual(
      expect.arrayContaining(['waiting_for_owner', 'waiting_for_owner_ended']),
    );
  });

  it('waits too when only the submit says that an answer is pending', async () => {
    const t = start([lease('A')]);
    await until(() => t.spawner.procs.length === 1);
    const api = (t.listener as unknown as { options: { api: ListenApi } })
      .options;
    const real = api.api;
    let blind = true;
    api.api = {
      request: async <T>(method: string, p: string, options?: object) => {
        if (blind && p.endsWith('/heartbeat-batch'))
          return { ok: ['A'], lost: [] } as T;
        if (blind && p.endsWith('/questions/wait'))
          throw new CliError('Busy', 'harness_wait_limit', 1, { status: 429 });
        return real.request<T>(method, p, options);
      },
    };
    t.state.questions.A = [ownerQuestion('db')];
    finish(t.spawner.procs[0], 'Finished.');
    await until(() => t.listener.state().waitingForOwner === 1);
    blind = false;
    t.state.questions.A = [ownerQuestion('db', 'Postgres')];
    await until(() => t.spawner.procs.length === 2);
    finish(t.spawner.procs[1], 'Finished with Postgres.');
    expect(await t.running).toMatchObject({ accepted: 1, failed: 0 });
  });

  it('keeps a job whose agent ended while Grow restarts, and never goes on without the answer', async () => {
    const t = start([lease('A')]);
    await until(() => t.spawner.procs.length === 1);
    const { options } = t.listener as unknown as {
      options: { api: ListenApi };
    };
    const real = options.api;
    /** Paths that a proxy without a server behind it answers. */
    let away = ['/heartbeat-batch', '/questions/wait'];
    const tries: string[] = [];
    options.api = {
      request: async <T>(method: string, p: string, more?: object) => {
        const end = away.find((path) => p.endsWith(path));
        if (!end) return real.request<T>(method, p, more);
        tries.push(end);
        throw new CliError('<html>', 'http_404', 1, { status: 404 });
      },
    };
    /** Waits for more tries of a path. */
    const more = async (end: string, count: number): Promise<void> => {
      tries.length = 0;
      await until(() => tries.filter((path) => path === end).length > count);
    };
    t.state.questions.A = [ownerQuestion('db')];
    finish(t.spawner.procs[0], 'I asked the owner and wait.');
    await more('/heartbeat-batch', 10);
    expect(t.names()).not.toContain('lost');
    away = [];
    await until(() => t.listener.state().waitingForOwner === 1);
    // Answered, but the answer itself cannot be read yet.
    away = ['/questions/wait'];
    t.state.questions.A = [ownerQuestion('db', 'Postgres')];
    await more('/questions/wait', 2);
    expect(t.spawner.procs).toHaveLength(1);
    away = [];
    await until(() => t.spawner.procs.length === 2);
    expect(t.spawner.procs[1].plan.stdin).toContain('Answer: Postgres');
    finish(t.spawner.procs[1], 'Done with Postgres.');
    expect(await t.running).toMatchObject({ accepted: 1, lost: 0 });
  });

  it('stops while it cannot check the job of an ended agent', async () => {
    const t = start([lease('A')]);
    await until(() => t.spawner.procs.length === 1);
    const { options } = t.listener as unknown as {
      options: { api: ListenApi };
    };
    let tries = 0;
    options.api = {
      request: async () => {
        tries += 1;
        throw new CliError('away', 'network_error', 1);
      },
    };
    finish(t.spawner.procs[0], 'Done.');
    await until(() => tries > 5);
    t.listener.stop();
    expect(await t.running).toMatchObject({ failed: 0, lost: 1 });
  });

  it('goes on when the answer came just as the agent ended, but not when the agent read it', async () => {
    const answered = ownerQuestion('db', 'Postgres');
    const t = start([lease('A')]);
    await until(() => t.spawner.procs.length === 1);
    t.state.questions.A = [answered];
    finish(t.spawner.procs[0], 'I asked the owner.');
    await until(() => t.spawner.procs.length === 2);
    finish(t.spawner.procs[1], 'Done.');
    expect(await t.running).toMatchObject({ accepted: 1 });

    const read = start([lease('B')]);
    await until(() => read.spawner.procs.length === 1);
    read.state.questions.B = [answered];
    finish(
      read.spawner.procs[0],
      'Done.',
      `{"type":"tool","at":"${answered.answer?.answeredAt}"}\n`,
    );
    expect(await read.running).toMatchObject({ accepted: 1 });
    expect(read.spawner.procs).toHaveLength(1);
  });

  it('never submits a question: corrects the agent once, then fails the job', async () => {
    const t = start([lease('A')]);
    await until(() => t.spawner.procs.length === 1);
    finish(t.spawner.procs[0], 'Which database do you want?');
    await until(() => t.spawner.procs.length === 2);
    const prompt = t.spawner.procs[1].plan.stdin;
    expect(prompt).toContain('ended with a question in its own chat');
    expect(prompt).toContain('> Which database do you want?');
    finish(t.spawner.procs[1], 'Postgres or MySQL?');
    expect(await t.running).toMatchObject({ failed: 1, accepted: 0 });
    expect(t.called('/submit')).toHaveLength(0);
    expect(t.spawner.procs).toHaveLength(2);
    const { reason } = t.called('/A/fail')[0].body as { reason: string };
    expect(reason).toContain('grow_ask_owner');
    expect(reason).toContain('Postgres or MySQL?');
  });

  it('submits JSON output that contains a question', async () => {
    const t = start([lease('A')]);
    await until(() => t.spawner.procs.length === 1);
    finish(t.spawner.procs[0], '```json\n{"faq":"Which size?"}\n```');
    expect(await t.running).toMatchObject({ accepted: 1 });
    expect(t.called('/submit')[0].body).toEqual({
      output: { faq: 'Which size?' },
    });
  });

  it('gives the slot of a waiting job to others, within a bound, and counts it again after the answer', async () => {
    const leases = Array.from({ length: 5 }, (_, i) => lease(`J${i}`, i));
    const t = start(leases, {}, { concurrency: 1, once: false });
    await until(() => t.spawner.procs.length === 1);
    t.state.questions.J0 = [ownerQuestion('db')];
    await t.listener.heartbeatAll();
    await until(() => t.spawner.procs.length === 2);
    expect(t.listener.state()).toMatchObject({ busy: 1, waitingForOwner: 1 });
    // One slot: only one waiting job may stay outside of it.
    t.state.questions.J1 = [ownerQuestion('db')];
    await until(() => t.listener.state().waitingForOwner === 2);
    await new Promise((r) => setTimeout(r, 60));
    expect(t.spawner.procs).toHaveLength(2);
    expect(t.listener.state().busy).toBe(1);
    // Both answered: both count, nothing is started twice.
    t.state.questions.J0 = [ownerQuestion('db', 'x')];
    t.state.questions.J1 = [ownerQuestion('db', 'x')];
    await until(() => t.listener.state().waitingForOwner === 0);
    expect(t.listener.state().busy).toBe(2);
    t.state.accepted.add('J0');
    t.spawner.procs[0].exit(0);
    await until(() => t.listener.state().busy === 1);
    await new Promise((r) => setTimeout(r, 40));
    expect(t.spawner.procs).toHaveLength(2);
    t.state.accepted.add('J1');
    t.spawner.procs[1].exit(0);
    await until(() => t.spawner.procs.length === 3);
    t.listener.stop();
    t.listener.stop();
    await t.running;
  });

  it('first Ctrl+C releases waiting jobs, with or without an agent, and lets others finish', async () => {
    const leases = ['A', 'B', 'C'].map((id, i) => lease(id, i));
    const t = start(leases, {}, { concurrency: 4, once: false });
    await until(() => t.spawner.procs.length === 3);
    t.state.questions = { A: [ownerQuestion('a')], B: [ownerQuestion('b')] };
    finish(procOf(t.spawner.procs, 'A'), 'Asked.');
    await until(() => t.listener.state().waitingForOwner === 2);
    t.listener.stop();
    await until(() => t.called('/release').length === 2);
    expect(procOf(t.spawner.procs, 'B').killed).toBe(true);
    expect(procOf(t.spawner.procs, 'C').killed).toBe(false);
    t.state.accepted.add('C');
    procOf(t.spawner.procs, 'C').exit(0);
    expect(await t.running).toMatchObject({
      accepted: 1,
      released: 2,
      failed: 0,
    });
    expect(t.events.find((e) => e.name === 'stopping')?.data).toEqual({
      running: 1,
      waitingForOwner: 2,
    });
    expect(t.spawner.procs).toHaveLength(3);
  });

  it('keeps an agent on Ctrl+C when its answer has just arrived', async () => {
    const t = start(
      [lease('A')],
      {},
      {
        once: false,
        timing: { claimDebounceMs: 1, tickMs: 5 },
      },
    );
    await until(() => t.spawner.procs.length === 1);
    t.state.questions.A = [ownerQuestion('a')];
    await t.listener.heartbeatAll();
    expect(t.listener.state().waitingForOwner).toBe(1);
    // The next heartbeat is 15 s away; stopping asks at once.
    t.state.questions.A = [ownerQuestion('a', 'yes')];
    t.listener.stop();
    await until(() => t.listener.state().waitingForOwner === 0);
    expect(t.spawner.procs[0].killed).toBe(false);
    t.state.accepted.add('A');
    t.spawner.procs[0].exit(0);
    expect(await t.running).toMatchObject({ accepted: 1, released: 0 });
  });

  it('stops waiting when the run of the job ends', async () => {
    const t = start([lease('A')]);
    await until(() => t.spawner.procs.length === 1);
    t.state.questions.A = [ownerQuestion('a')];
    finish(t.spawner.procs[0], 'Asked.');
    await until(() => t.listener.state().waitingForOwner === 1);
    t.listener.onRun({
      type: 'run.stopped',
      at: 'now',
      projectId: P,
      executionId: 'run-A',
      status: 'cancelled',
    });
    expect(await t.running).toMatchObject({ lost: 1, failed: 0 });
    expect(t.spawner.procs).toHaveLength(1);
  });

  it('does not start an agent again for ever', async () => {
    const t = start([lease('A')]);
    for (let i = 0; i <= MAX_ANSWER_RESTARTS; i++) {
      await until(() => t.spawner.procs.length === i + 1);
      t.state.questions.A = [ownerQuestion(`q${i}`, 'yes')];
      finish(t.spawner.procs[i], 'Asked.');
    }
    expect(await t.running).toMatchObject({ failed: 1 });
    expect(t.spawner.procs).toHaveLength(MAX_ANSWER_RESTARTS + 1);
  });

  it('behaves as before with a server that has no questions', async () => {
    const t = start([lease('A')], { oldServer: true });
    await until(() => t.spawner.procs.length === 1);
    finish(t.spawner.procs[0], 'Is this the result?');
    expect(await t.running).toMatchObject({ accepted: 1 });
    expect(t.called('/submit')[0].body).toEqual({
      output: 'Is this the result?',
    });
    expect(t.names()).not.toContain('waiting_for_owner');
  });

  it('shows waiting jobs in the status line and the log', () => {
    const state = {
      mode: 'stream' as const,
      busy: 1,
      capacity: 8,
      waiting: 0,
      waitingForOwner: 0,
      accepted: 2,
      failed: 0,
      lost: 0,
    };
    expect(statusLine(state)).not.toContain('your answer');
    expect(statusLine({ ...state, waitingForOwner: 2 })).toContain(
      '2 waiting for your answer in the User Panel',
    );
    expect(describeListenEvent('waiting_for_owner', { leaseId: 'A' })).toBe(
      'A is waiting for your answer in the User Panel',
    );
    expect(
      describeListenEvent('stopping', { running: 1, waitingForOwner: 2 }),
    ).toContain('Releasing 2 job(s) that wait for your answer');
  });
});

describe('Listener', () => {
  it('releases leases a server returns beyond the slots it asked for', async () => {
    const all = Array.from({ length: 6 }, (_, i) => lease(`X${i}`, i));
    const state = {
      claimable: all.slice(),
      accepted: new Set<string>(),
      overClaim: true,
    };
    const { api, calls } = fakeApi(state);
    const spawner = fakeSpawner();
    const { listener } = makeListener({
      api,
      spawner,
      concurrency: 2,
      events: snapshotSource(all.slice()),
    });
    const running = listener.run();
    await until(
      () =>
        calls.filter((c) => c.path.endsWith('/release')).length === 5 &&
        spawner.procs.length === 1,
    );
    // concurrency 2 → 1 regular slot (one stays free for sub-tasks).
    expect(spawner.procs).toHaveLength(1);
    listener.stop();
    for (const proc of spawner.procs) proc.exit(0);
    await running.catch(() => undefined);
  });

  it('claims in batches up to the free slots and never runs more agents than --concurrency', async () => {
    const all = Array.from({ length: 7 }, (_, i) => lease(`L${i}`, i));
    const state = { claimable: all.slice(), accepted: new Set<string>() };
    const { api, calls } = fakeApi(state);
    const spawner = fakeSpawner();
    const { listener, events, heartbeats } = makeListener({
      api,
      spawner,
      concurrency: 4,
      events: snapshotSource(all.slice()),
    });
    const running = listener.run();
    await until(() => spawner.procs.length === 3);
    const firstClaim = calls.find((c) => c.path.endsWith('/claim-batch'));
    expect(firstClaim?.body).toEqual({ max: 3, includeSubtasks: false });
    expect(firstClaim?.path).toBe(`projects/${P}/harness/nodes/claim-batch`);
    // Child env and prompt.
    expect(procOf(spawner.procs, 'L0').plan.env).toMatchObject({
      GROW_LEASE_ID: 'L0',
      GROW_PROJECT_ID: P,
      GROW_API_URL: API,
    });
    expect(procOf(spawner.procs, 'L0').plan.stdin).toContain('`L0`');
    const dir = procOf(spawner.procs, 'L0').plan.cwd;
    expect(fs.existsSync(path.join(dir, 'PROMPT.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'instructions.json'))).toBe(true);
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'mcp.json'), 'utf8')),
    ).toEqual({
      mcpServers: {
        grow: {
          type: 'stdio',
          command: '/usr/bin/node',
          args: ['/opt/growcodes.js', 'mcp'],
        },
      },
    });
    // Two agents submit; their slots refill from the remaining leases.
    for (const proc of spawner.procs.slice(0, 2)) {
      state.accepted.add(proc.plan.env.GROW_LEASE_ID);
      proc.exit(0);
    }
    await until(() => spawner.procs.length === 5);
    for (let round = 0; round < 3; round++) {
      for (const proc of spawner.procs) {
        state.accepted.add(proc.plan.env.GROW_LEASE_ID);
        proc.exit(0);
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    await until(() => spawner.procs.length === 7);
    for (const proc of spawner.procs) {
      state.accepted.add(proc.plan.env.GROW_LEASE_ID);
      proc.exit(0);
    }
    await until(() => listener.state().busy === 0);
    listener.stop();
    const summary = await running;
    expect(summary).toMatchObject({ accepted: 7, failed: 0, claimed: 7 });
    expect(spawner.maxRunning).toBeLessThanOrEqual(3);
    expect(calls.some((c) => c.path.endsWith('/fail'))).toBe(false);
    expect(events.filter((e) => e.name === 'accepted')).toHaveLength(7);
    expect(heartbeats.length).toBeGreaterThan(0);
    // Accepted jobs keep no files unless --keep-files (removeDir not set here).
  });

  it('kills the agent of a lost lease (batch heartbeat or lease.closed event) and does not fail it', async () => {
    const leases = [lease('A'), lease('B', 1)];
    const state = {
      claimable: leases.slice(),
      lost: new Map<string, string>(),
    };
    const { api, calls } = fakeApi(state);
    const spawner = fakeSpawner();
    const source = snapshotSource(leases.slice());
    const { listener } = makeListener({ api, spawner, events: source });
    const running = listener.run();
    await until(() => spawner.procs.length === 2);
    state.lost.set('A', 'cancelled');
    await listener.heartbeatAll();
    await until(() => procOf(spawner.procs, 'A').killed);
    source.handlers?.onLease?.({
      type: 'lease.closed',
      at: 'now',
      projectId: P,
      lease: { ...lease('B', 1), status: 'expired', mine: true },
    });
    await until(() => procOf(spawner.procs, 'B').killed);
    await until(() => listener.state().busy === 0);
    listener.stop();
    const summary = await running;
    expect(summary).toMatchObject({ lost: 2, failed: 0 });
    expect(calls.some((c) => c.path.endsWith('/fail'))).toBe(false);
    const hb = calls.find((c) => c.path.endsWith('/heartbeat-batch'));
    expect(hb?.body).toEqual({ leaseIds: ['A', 'B'] });
  });

  it('fails a lease whose agent exited without submitting, with the exit code and a redacted stderr tail', async () => {
    const state = { claimable: [lease('X')] };
    const { api, calls } = fakeApi(state);
    const spawner = fakeSpawner(`boom: Authorization: Bearer ${PERSONAL}`);
    const { listener } = makeListener({
      api,
      spawner,
      events: snapshotSource([lease('X')]),
      once: true,
    });
    const running = listener.run();
    await until(() => spawner.procs.length === 1);
    spawner.procs[0].exit(3);
    const summary = await running;
    expect(summary).toMatchObject({ failed: 1, accepted: 0 });
    const fail = calls.find((c) => c.path.endsWith('/X/fail'));
    const reason = (fail?.body as { reason: string }).reason;
    expect(reason).toContain('exited with code 3');
    expect(reason).toContain('boom');
    expect(reason).not.toContain('PERSONALSECRET');
    expect(reason.length).toBeLessThanOrEqual(1900);
  });

  it('reports a failed claim with its trace ID', async () => {
    const { api: base } = fakeApi({ claimable: [lease('T')] });
    let failures = 1;
    const api: ListenApi = {
      request: async <T>(method: string, p: string, options?: object) => {
        if (p.endsWith('/claim-batch') && failures-- > 0)
          throw new CliError('Broken', 'broken', 1, {
            status: 500,
            traceId: 'a'.repeat(32),
          });
        return base.request<T>(method, p, options);
      },
    };
    const spawner = fakeSpawner();
    const { listener, events } = makeListener({
      api,
      spawner,
      once: true,
      events: snapshotSource([lease('T')]),
    });
    const running = listener.run();
    await until(() => spawner.procs.length === 1);
    spawner.procs[0].exit(0);
    await running;
    const failed = events.find((e) => e.name === 'claim_failed');
    expect(failed?.data).toEqual({
      projectId: P,
      message: 'Broken',
      traceId: 'a'.repeat(32),
    });
    expect(describeListenEvent('claim_failed', failed?.data ?? {})).toBe(
      `Claim failed in ${P}: Broken (Trace ID: ${'a'.repeat(32)})`,
    );
  });

  it('never fails a lease when its state cannot be checked after the agent exited', async () => {
    const { api: base, calls } = fakeApi({ claimable: [lease('N')] });
    const api: ListenApi = {
      request: async <T>(method: string, p: string, options?: object) => {
        if (p.endsWith('/heartbeat-batch')) throw new Error('network down');
        return base.request<T>(method, p, options);
      },
    };
    const spawner = fakeSpawner();
    const { listener } = makeListener({
      api,
      spawner,
      once: true,
      events: snapshotSource([lease('N')]),
    });
    const running = listener.run();
    await until(() => spawner.procs.length === 1);
    spawner.procs[0].exit(0);
    expect(await running).toMatchObject({ failed: 0, lost: 1 });
    expect(calls.some((c) => c.path.endsWith('/fail'))).toBe(false);
  });

  it('first stop lets running agents finish and claims nothing more; second stop kills and releases', async () => {
    const leases = [lease('S1'), lease('S2', 1), lease('S3', 2)];
    const state = { claimable: leases.slice(), accepted: new Set<string>() };
    const { api, calls } = fakeApi(state);
    const spawner = fakeSpawner();
    const { listener } = makeListener({
      api,
      spawner,
      concurrency: 3,
      events: snapshotSource(leases.slice()),
    });
    const running = listener.run();
    await until(() => spawner.procs.length === 2);
    listener.stop();
    state.accepted.add('S1');
    procOf(spawner.procs, 'S1').exit(0);
    await new Promise((r) => setTimeout(r, 50));
    // The freed slot is not refilled while stopping.
    expect(spawner.procs).toHaveLength(2);
    listener.stop();
    const summary = await running;
    expect(procOf(spawner.procs, 'S2').killed).toBe(true);
    expect(summary).toMatchObject({ accepted: 1, released: 1, failed: 0 });
    expect(calls.some((c) => c.path.endsWith('/S2/release'))).toBe(true);
    expect(calls.filter((c) => c.path.endsWith('/claim-batch'))).toHaveLength(
      1,
    );
  });

  it('falls back to the long-poll when the stream is unsupported', async () => {
    const state = { claimable: [lease('P1')], accepted: new Set<string>() };
    const { api, calls } = fakeApi(state);
    const spawner = fakeSpawner();
    const { listener, events } = makeListener({
      api,
      spawner,
      once: true,
      events: { run: async () => 'unsupported' as const },
    });
    const running = listener.run();
    await until(() => spawner.procs.length === 1);
    state.accepted.add('P1');
    spawner.procs[0].exit(0);
    expect(await running).toMatchObject({ accepted: 1 });
    expect(events.some((e) => e.name === 'fallback')).toBe(true);
    expect(
      calls.find((c) => c.path === `projects/${P}/harness/nodes/wait`),
    ).toBeTruthy();
  });

  it('keeps a quarter of the slots for swarm sub-tasks (one slot takes either)', () => {
    expect([1, 2, 3, 4, 8, 10, 80].map(regularSlotCap)).toEqual([
      1, 1, 2, 3, 6, 7, 60,
    ]);
  });

  it('claims sub-tasks first by lease id, caps regular leases, and never deadlocks on parents', async () => {
    const parents = Array.from({ length: 6 }, (_, i) => lease(`R${i}`, i));
    const state = {
      claimable: parents.slice(),
      accepted: new Set<string>(),
    };
    const { api, calls } = fakeApi(state);
    const spawner = fakeSpawner();
    const source = snapshotSource(parents.slice());
    const { listener } = makeListener({
      api,
      spawner,
      concurrency: 4,
      events: source,
    });
    const running = listener.run();
    // 4 slots: regular leases may take only 3.
    await until(() => spawner.procs.length === 3);
    await new Promise((r) => setTimeout(r, 40));
    expect(spawner.procs).toHaveLength(3);
    const first = calls.find((c) => c.path.endsWith('/claim-batch'));
    expect(first?.body).toEqual({ max: 3, includeSubtasks: false });
    // A parent splits its work: two sub-tasks appear (newer than the waiting parents).
    const subs = [
      lease('S1', 30, { parentLeaseId: 'R0', runtime: 'subtask' }),
      lease('S2', 31, { parentLeaseId: 'R0', runtime: 'subtask' }),
    ];
    state.claimable.push(...subs);
    for (const sub of subs)
      source.handlers?.onLease?.({
        type: 'lease.claimable',
        at: 'now',
        projectId: P,
        lease: { ...sub, runtime: 'subtask', mine: false },
      });
    // The reserved slot takes the oldest sub-task by id, before older parents.
    await until(() => spawner.procs.length === 4);
    const subClaim = calls.filter((c) => c.path.endsWith('/claim-batch'))[1];
    expect(subClaim.body).toEqual({ max: 1, leaseIds: ['S1'] });
    expect(procOf(spawner.procs, 'S1')).toBeTruthy();
    // When the sub-task finishes, its slot goes to the next sub-task, not a parent.
    state.accepted.add('S1');
    procOf(spawner.procs, 'S1').exit(0);
    await until(() => spawner.procs.length === 5);
    expect(procOf(spawner.procs, 'S2')).toBeTruthy();
    expect(
      calls.filter((c) => c.path.endsWith('/claim-batch'))[2].body,
    ).toEqual({ max: 1, leaseIds: ['S2'] });
    listener.stop();
    listener.stop();
    await running;
    expect(spawner.maxRunning).toBeLessThanOrEqual(4);
  });

  it('starts each lease with its own requested effort, also when the instructions fail', async () => {
    const claimable = ['E1', 'E2', 'E3', 'E4', 'E5'].map((id, i) =>
      lease(id, i),
    );
    const { api } = fakeApi({
      claimable: claimable.slice(),
      accepted: new Set(claimable.map((l) => l.leaseId)),
      efforts: { E1: 'low', E2: 'max', E3: 'high & calc', E4: 'fail' },
    });
    const spawner = fakeSpawner();
    const { listener, events } = makeListener({
      api,
      spawner,
      events: snapshotSource(claimable),
      agent: 'claude',
      exec: undefined,
      concurrency: 8,
      once: true,
      effortLevels: ['low', 'medium', 'high'],
      childEnv: { CLAUDE_CODE_EFFORT_LEVEL: 'medium' },
    });
    const run = listener.run();
    await until(() => spawner.procs.length === 5);
    const effortOf = (id: string) => {
      const { args, env } = procOf(spawner.procs, id).plan;
      const at = args.indexOf('--effort');
      return [at < 0 ? null : args[at + 1], env.CLAUDE_CODE_EFFORT_LEVEL];
    };
    expect(effortOf('E1')).toEqual(['low', undefined]);
    expect(effortOf('E2')).toEqual(['high', undefined]);
    for (const id of ['E3', 'E4', 'E5'])
      expect(effortOf(id)).toEqual([null, 'medium']);
    const started = Object.fromEntries(
      events
        .filter((e) => e.name === 'started')
        .map((e) => [e.data.leaseId, [e.data.effort, e.data.requestedEffort]]),
    );
    expect(started).toEqual({
      E1: ['low', 'low'],
      E2: ['high', 'max'],
      E3: [null, null],
      E4: [null, null],
      E5: [null, null],
    });
    for (const proc of spawner.procs) proc.exit(0);
    expect((await run).accepted).toBe(5);
  });

  it('rejects a concurrency outside 1-80', () => {
    const { api } = fakeApi({ claimable: [] });
    expect(() =>
      makeListener({ api, spawner: fakeSpawner(), concurrency: 81 }),
    ).toThrow(/1-80/);
  });
});

describe('growcodes listen and workflow subtasks (CLI)', () => {
  /** Runs the CLI against fake routes with a personal token. */
  async function cli(
    argv: string[],
    routes: Route[],
    extra: {
      which?: Record<string, string | null>;
      spawner?: AgentSpawner;
      run?: FakeOptions['run'];
      platform?: NodeJS.Platform;
      env?: Record<string, string>;
    } = {},
  ) {
    const f = makeRuntime({
      routes,
      which: extra.which,
      run: extra.run,
      platform: extra.platform,
      env: {
        ...extra.env,
        GROWCODES_API_URL: API,
        GROWCODES_TOKEN_STORE: 'file',
        GROWCODES_TOKEN: PERSONAL,
      },
    });
    if (extra.spawner) f.rt.agentSpawner = extra.spawner;
    const code = await main(argv, f.rt);
    return { code, f, out: f.stdout(), err: f.stderr() };
  }

  it('validates flags and prints a dry-run plan without claiming', async () => {
    expect(
      (await cli(['listen', '-p', P, '--concurrency', '0'], [])).code,
    ).toBe(2);
    expect((await cli(['listen', '-p', P, '--all'], [])).code).toBe(2);
    expect(
      (await cli(['listen', '-p', P, '--agent', 'codex', '--exec', 'x'], []))
        .code,
    ).toBe(2);
    const none = await cli(['listen', '-p', P], [], { which: {} });
    expect(none.code).toBe(2);
    expect(none.err).toContain('Neither `codex` nor `claude`');
    const dry = await cli(
      ['listen', '-p', P, '--dry-run', '--json', '--concurrency', '20'],
      [],
      { which: { codex: '/usr/bin/codex' } },
    );
    expect(dry.code).toBe(0);
    expect(dry.err).not.toContain('lowered');
    const plan = JSON.parse(dry.out);
    expect(plan).toMatchObject({
      dryRun: true,
      projectIds: [P],
      concurrency: 20,
      agent: 'codex',
      agentFound: true,
      command: 'codex',
      promptOnStdin: true,
    });
    expect(plan.args).toContain('--json');
    expect(dry.f.requests).toHaveLength(0);
    const help = await cli(['listen', '--help'], []);
    expect(help.out).toContain('growcodes listen');
    expect(help.out).toContain('--concurrency');
  });

  it('runs at most 20 jobs at once and lowers a higher number (GRO-3310)', async () => {
    for (const [wanted, used] of [
      ['21', 20],
      ['80', 20],
      ['19', 19],
    ] as const) {
      const run = await cli(
        ['listen', '-p', P, '--dry-run', '--json', '--concurrency', wanted],
        [],
        { which: { codex: '/usr/bin/codex' } },
      );
      expect(run.code).toBe(0);
      expect(JSON.parse(run.out).concurrency).toBe(used);
      if (Number(wanted) > 20)
        expect(run.err).toContain(`--concurrency ${wanted} lowered to 20`);
      else expect(run.err).not.toContain('lowered');
    }
    expect(
      (await cli(['listen', '-p', P, '--concurrency', '2.5'], [])).code,
    ).toBe(2);
  });

  it('--once over the stream: claim-batch, one agent per lease, accepted, summary JSON', async () => {
    const accepted = new Set<string>();
    const encoder = new TextEncoder();
    const routes: Route[] = [
      route('GET', `${BASE}/harness/events`, () => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `event: ready\ndata: {"connectionId":"c","projectIds":["${P}"],"serverTime":"t"}\n\n` +
                  `event: snapshot\ndata: ${JSON.stringify({ leases: [lease('Q1'), lease('Q2', 1)] })}\n\n`,
              ),
            );
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }),
      route(
        'POST',
        `${BASE}/projects/${P}/harness/nodes/claim-batch`,
        (req) => {
          expect(JSON.parse(req.body ?? '{}')).toEqual({
            max: 2,
            includeSubtasks: false,
          });
          return json({
            claimed: [lease('Q1'), lease('Q2', 1)].map((l) => ({
              lease: { ...l, status: 'claimed' },
              heartbeatIntervalSeconds: 60,
            })),
            remaining: 0,
          });
        },
      ),
      route('GET', /\/harness\/nodes\/Q\d\/instructions$/, () =>
        json({ leaseId: 'Q', userPrompt: 'Do it' }),
      ),
      route(
        'POST',
        `${BASE}/projects/${P}/harness/nodes/heartbeat-batch`,
        (req) => {
          const ids = JSON.parse(req.body ?? '{}').leaseIds as string[];
          return json({
            ok: ids.filter((id) => !accepted.has(id)),
            lost: ids
              .filter((id) => accepted.has(id))
              .map((leaseId) => ({ leaseId, status: 'accepted' })),
          });
        },
      ),
      route(
        'POST',
        `${BASE}/harness/sessions/heartbeat`,
        () => new Response(null, { status: 204 }),
      ),
    ];
    const spawner = fakeSpawner();
    const done = cli(
      [
        'listen',
        '-p',
        P,
        '--once',
        '--json',
        '--agent',
        'custom',
        '--exec',
        'run-agent',
      ],
      routes,
      { spawner },
    );
    await until(() => spawner.procs.length === 2);
    for (const proc of spawner.procs) {
      accepted.add(proc.plan.env.GROW_LEASE_ID);
      proc.exit(0);
    }
    const { code, out, f } = await done;
    expect(code).toBe(0);
    const lines = out
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.event)).toEqual(
      expect.arrayContaining(['listening', 'claimed', 'started', 'accepted']),
    );
    expect(lines[lines.length - 1]).toMatchObject({
      event: 'summary',
      accepted: 2,
      failed: 0,
    });
    expect(out).not.toContain('PERSONALSECRET');
    const heartbeat = f.requests.find((r) =>
      r.url.pathname.endsWith('/harness/sessions/heartbeat'),
    );
    expect(JSON.parse(heartbeat?.body ?? '{}')).toMatchObject({
      transport: 'cli',
      capacity: 8,
      projectId: P,
    });
    // The agent's MCP proxy is this CLI with the same API and MCP URLs.
    expect(spawner.procs[0].plan.env.GROWCODES_API_URL).toBe(API);
  });

  /** Platform with two claimable leases and an effort per lease. */
  function effortPlatform(efforts: Record<string, unknown>) {
    const accepted = new Set<string>();
    const leases = [lease('Q1'), lease('Q2', 1)];
    const nodes = `${BASE}/projects/${P}/harness/nodes`;
    const routes: Route[] = [
      route(
        'GET',
        `${BASE}/harness/events`,
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    `event: ready\ndata: {"connectionId":"c","projectIds":["${P}"],"serverTime":"t"}\n\n` +
                      `event: snapshot\ndata: ${JSON.stringify({ leases })}\n\n`,
                  ),
                );
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          ),
      ),
      route('POST', `${nodes}/claim-batch`, () =>
        json({
          claimed: leases.map((l) => ({
            lease: { ...l, status: 'claimed' },
            heartbeatIntervalSeconds: 60,
          })),
          remaining: 0,
        }),
      ),
      route('GET', /\/harness\/nodes\/Q\d\/instructions$/, (req) => {
        const id = req.url.pathname.split('/').at(-2) ?? '';
        return json({
          leaseId: id,
          userPrompt: 'Do it',
          requestedEffort: efforts[id],
        });
      }),
      route('POST', `${nodes}/heartbeat-batch`, () =>
        json({
          ok: [],
          lost: [...accepted].map((leaseId) => ({
            leaseId,
            status: 'accepted',
          })),
        }),
      ),
      route(
        'POST',
        `${BASE}/harness/sessions/heartbeat`,
        () => new Response(null, { status: 204 }),
      ),
    ];
    return { routes, accepted };
  }

  /** Runs `listen --once` over {@link effortPlatform} until both jobs are done. */
  async function listenWithEfforts(
    argv: string[],
    efforts: Record<string, unknown>,
    extra: Parameters<typeof cli>[2],
  ) {
    const { routes, accepted } = effortPlatform(efforts);
    const spawner = fakeSpawner();
    const done = cli(['listen', '-p', P, '--once', ...argv], routes, {
      ...extra,
      spawner,
    });
    await until(() => spawner.procs.length === 2);
    for (const proc of spawner.procs) {
      accepted.add(proc.plan.env.GROW_LEASE_ID);
      proc.exit(0);
    }
    const result = await done;
    expect(result.code).toBe(0);
    return {
      ...result,
      argsOf: (id: string) => procOf(spawner.procs, id).plan.args,
    };
  }

  it('passes the effort of the instructions to codex, lowered to what its model supports', async () => {
    const levels = ['low', 'medium', 'high', 'xhigh'];
    const { argsOf, err, f } = await listenWithEfforts(
      ['--agent', 'codex', '--model', 'small'],
      { Q1: 'medium', Q2: 'max' },
      {
        which: { codex: '/usr/bin/codex' },
        run: () => ({
          status: 0,
          stdout: JSON.stringify({
            models: [
              {
                slug: 'small',
                supported_reasoning_levels: levels.map((effort) => ({
                  effort,
                })),
              },
            ],
          }),
          stderr: '',
        }),
      },
    );
    expect(argsOf('Q1')).toContain("model_reasoning_effort='medium'");
    expect(argsOf('Q2')).toContain("model_reasoning_effort='xhigh'");
    expect(err).toMatch(/Started codex for Q1 \(pid \d+, effort medium\)/);
    expect(err).toMatch(
      /Started codex for Q2 \(pid \d+, effort xhigh; max requested\)/,
    );
    // Asked once, not per job.
    expect(f.runs.map((r) => [r.command, ...r.args])).toEqual([
      ['/usr/bin/codex', 'debug', 'models'],
    ]);
  });

  it('asks claude --help once; an old version gets no flag and one warning', async () => {
    const efforts = { Q1: 'high', Q2: 'low' };
    const which = { claude: '/usr/bin/claude' };
    const current = await listenWithEfforts(['--agent', 'claude'], efforts, {
      which,
      run: () => ({
        status: 0,
        stdout: '  --effort <level>  Effort (low, medium, high)\n',
        stderr: '',
      }),
    });
    expect(current.argsOf('Q1')).toContain('--effort');
    expect(current.argsOf('Q2')).toContain('--effort');
    expect(current.err).not.toContain('Warning');
    expect(current.f.runs).toHaveLength(1);

    const old = await listenWithEfforts(['--agent', 'claude'], efforts, {
      which,
      run: () => ({ status: 0, stdout: '  --model <m>\n', stderr: '' }),
    });
    expect(old.argsOf('Q1')).not.toContain('--effort');
    expect(old.err.match(/Warning: .*no --effort/g)).toHaveLength(1);
    expect(old.err).toContain('effort high requested but not passed');

    const broken = await listenWithEfforts(
      ['--agent', 'claude', '--json'],
      efforts,
      { which, run: () => ({ status: 1, stdout: '', stderr: 'x' }) },
    );
    expect(broken.argsOf('Q1')).not.toContain('--effort');
    expect(broken.out.match(/"event":"warning"/g)).toHaveLength(1);
  });

  it('runs a Windows .cmd shim through cmd.exe for the check, and skips unsafe paths', async () => {
    const run = () => ({
      status: 0,
      stdout: '  --effort <level>  (low, medium, high)\n',
      stderr: '',
    });
    const shim = 'C:\\npm\\claude.cmd';
    const ok = await listenWithEfforts(
      ['--agent', 'claude'],
      { Q1: 'high' },
      { platform: 'win32', which: { claude: shim }, run },
    );
    expect(ok.f.runs[0]).toMatchObject({
      command: 'cmd.exe',
      args: ['/d', '/c', shim, '--help'],
    });
    expect(ok.argsOf('Q1')).toContain('--effort');
    const unsafe = await listenWithEfforts(
      ['--agent', 'claude'],
      { Q1: 'high' },
      { platform: 'win32', which: { claude: 'C:\\a&b\\claude.cmd' }, run },
    );
    expect(unsafe.f.runs).toHaveLength(0);
    expect(unsafe.argsOf('Q1')).not.toContain('--effort');
  });

  it('checks nothing when --agent-args set the effort, or for a custom agent', async () => {
    const own = await listenWithEfforts(
      ['--agent', 'claude', '--agent-args=--effort low'],
      { Q1: 'high' },
      { which: { claude: '/usr/bin/claude' } },
    );
    expect(own.f.runs).toHaveLength(0);
    expect(own.argsOf('Q1').slice(-2)).toEqual(['--effort', 'low']);
    const custom = await listenWithEfforts(
      ['--agent', 'custom', '--exec', './a.sh'],
      { Q1: 'high' },
      {},
    );
    expect(custom.f.runs).toHaveLength(0);
    expect(custom.err).toContain('effort high requested)');
  });

  it('workflow wait returns a batch from the stream; workflow subtasks create/list', async () => {
    const encoder = new TextEncoder();
    const routes: Route[] = [
      route(
        'POST',
        `${BASE}/harness/sessions/heartbeat`,
        () => new Response(null, { status: 204 }),
      ),
      route(
        'GET',
        `${BASE}/harness/events`,
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  encoder.encode(
                    `event: ready\ndata: {}\n\nevent: snapshot\ndata: ${JSON.stringify({ leases: [lease('W2', 2), lease('W1', 1), { ...lease('W0'), status: 'claimed' }] })}\n\n`,
                  ),
                );
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          ),
      ),
      route(
        'POST',
        `${BASE}/projects/${P}/harness/nodes/L1/subtasks`,
        (req) => {
          const body = JSON.parse(req.body ?? '{}');
          return json({
            subtasks: body.subtasks.map((s: { title: string }, i: number) =>
              lease(`S${i}`, i, { parentLeaseId: 'L1', nodeLabel: s.title }),
            ),
          });
        },
      ),
      route('GET', `${BASE}/projects/${P}/harness/nodes/L1/subtasks`, () =>
        json({
          parentLeaseId: 'L1',
          subtasks: [
            {
              lease: lease('S0', 0, { status: 'accepted' }),
              title: 'Part A',
              output: 'done A',
            },
          ],
          counts: { open: 0, accepted: 1, failed: 0, cancelled: 0 },
        }),
      ),
    ];
    const wait = await cli(['workflow', 'wait', '-p', P, '--json'], routes);
    expect(wait.code).toBe(0);
    const result = JSON.parse(wait.out);
    expect(result.transport).toBe('stream');
    expect(result.leases.map((l: HarnessNodeLease) => l.leaseId)).toEqual([
      'W1',
      'W2',
    ]);
    const created = await (async () => {
      const f = makeRuntime({
        routes,
        stdin: JSON.stringify([
          {
            title: 'Part A',
            prompt: 'Do A',
            agentRole: 'project-build-developer',
          },
          { title: 'Part B', prompt: 'Do B', inputs: { n: 2 } },
        ]),
        env: {
          GROWCODES_API_URL: API,
          GROWCODES_TOKEN_STORE: 'file',
          GROWCODES_TOKEN: PERSONAL,
        },
      });
      const code = await main(
        ['workflow', 'subtasks', 'create', 'L1', '-p', P, '--file', '-'],
        f.rt,
      );
      return { code, out: f.stdout(), f };
    })();
    expect(created.code).toBe(0);
    const sent = created.f.requests.find((r) => r.method === 'POST');
    expect(JSON.parse(sent?.body ?? '{}')).toEqual({
      subtasks: [
        {
          title: 'Part A',
          prompt: 'Do A',
          agentRole: 'project-build-developer',
        },
        { title: 'Part B', prompt: 'Do B', inputs: { n: 2 } },
      ],
    });
    const subtask = { title: 'A', prompt: 'B' };
    expect(() =>
      parseSubtasks(JSON.stringify([{ ...subtask, agentRole: 3 }])),
    ).toThrow(/agentRole/);
    expect(
      parseSubtasks(JSON.stringify([{ ...subtask, agentRole: null }])),
    ).toEqual([{ ...subtask, agentRole: null }]);
    expect(created.out).toContain('Created 2 sub-task(s) of L1');
    const list = await cli(
      ['workflow', 'subtasks', 'list', 'L1', '-p', P],
      routes,
    );
    expect(list.out).toContain('1 accepted');
    expect(list.out).toContain('done A');
    const bad = await cli(
      ['workflow', 'subtasks', 'merge', 'L1', '-p', P],
      routes,
    );
    expect(bad.code).toBe(2);
  });
});
