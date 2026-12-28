/**
 * Waiting through a restart of Grow (GRO-3389): `workflow wait`, `workflow
 * answers` (GRO-3384) and `listen`
 * against a server that is away for minutes, answers 502/503, drops the
 * connection in the middle of a wait, limits or refuses. Time is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSpawner } from '../src/listen/agents.js';
import { CliError } from '../src/errors.js';
import { retryAfterMs } from '../src/http.js';
import {
  ConnectionMonitor,
  isOutage,
  reconnectDelay,
} from '../src/listen/connection.js';
import { HarnessEventStream } from '../src/listen/sse.js';
import { main } from '../src/main.js';
import {
  API,
  BASE,
  json,
  makeRuntime,
  type Route,
  type SeenRequest,
} from './helpers.js';

const P = 'proj-1';
const MINUTE = 60_000;
const NODES = `${BASE}/projects/${P}/harness/nodes`;

/** What the server does with a request: answer it, or be away. */
type Mode = 'up' | 'unreachable' | ((req: SeenRequest) => Response);

/** An answer without a server behind the proxy. */
const proxyPage = (status: number) => (): Response =>
  new Response(`<html>\n<h1>${status}</h1>\n</html>`, { status });

/** The question of job L1 to the project owner, open and answered. */
const QUESTION = {
  questionId: 'Q1',
  mine: true,
  kind: 'decision',
  status: 'open',
  question: 'Which database?',
  reason: 'The model',
  options: [],
  recommendedOptionId: null,
  recommendationReason: null,
  answer: null as object | null,
  askedAt: '2026-12-28T17:40:00Z',
};
const ANSWERED = {
  ...QUESTION,
  status: 'answered',
  answer: {
    optionId: null,
    optionLabel: null,
    text: 'Postgres',
    answeredAt: '2026-12-28T17:50:00Z',
  },
};

/** A Grow server with an event stream, a long-poll and claims. */
function fakeGrow() {
  const open = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const waits = new Set<(answer: Response | Error) => void>();
  const state = {
    mode: 'up' as Mode,
    /** Answers of single paths while the server is up. */
    only: {} as Record<string, (req: SeenRequest) => Response>,
    work: [] as string[],
    /** The owner answered the question of the job. */
    answered: false,
    /** Seconds each wait for an answer asked for. */
    asked: [] as number[],
    /** Time of every request that waits for work. */
    tries: [] as number[],
  };
  const leases = () =>
    state.work.map((leaseId) => ({
      leaseId,
      projectId: P,
      status: 'claimable',
      workflowName: 'Setup',
      nodeLabel: leaseId,
      parentLeaseId: null,
      createdAt: '2026-12-28T17:50:00Z',
    }));
  const waitBody = () => ({
    leases: leases(),
    timedOut: state.work.length === 0,
    activeRuns: 1,
    waitingForHarness: 1,
  });
  /** Holds a request until the time is over or the server stops. */
  const hold = (seconds: number, answer: () => Response) =>
    new Promise<Response>((resolve, reject) => {
      const end = (result: Response | Error): void => {
        waits.delete(end);
        if (result instanceof Error) reject(result);
        else resolve(result);
      };
      waits.add(end);
      setTimeout(() => end(answer()), seconds * 1000);
    });
  const handler: Route = (req) => {
    const path = req.url.pathname;
    const waiting = path === `${BASE}/harness/events` || path.endsWith('/wait');
    if (waiting) state.tries.push(Date.now());
    if (state.mode === 'unreachable') throw new TypeError('fetch failed');
    if (state.mode !== 'up') return state.mode(req);
    const special = Object.entries(state.only).find(([p]) => path.endsWith(p));
    if (special) return special[1](req);
    if (path === `${BASE}/harness/events`) {
      let mine: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          mine = controller;
          open.add(controller);
          controller.enqueue(
            new TextEncoder().encode(
              `event: ready\ndata: {}\n\nevent: snapshot\ndata: ${JSON.stringify({ leases: leases() })}\n\n`,
            ),
          );
        },
        cancel: () => void open.delete(mine),
      });
      return new Response(body, {
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    if (path === `${NODES}/L1/questions/wait`) {
      const seconds = JSON.parse(req.body ?? '{}').timeoutSeconds as number;
      state.asked.push(seconds);
      const body = () => ({
        questions: [QUESTION, ...(state.answered ? [ANSWERED] : [])].slice(-1),
        openCount: state.answered ? 0 : 1,
        timedOut: !state.answered,
      });
      return state.answered ? json(body()) : hold(seconds, () => json(body()));
    }
    if (path === `${NODES}/wait`) {
      if (state.work.length) return json(waitBody());
      return hold(Number(req.url.searchParams.get('timeoutSeconds')), () =>
        json(waitBody()),
      );
    }
    if (path === `${NODES}/claim-batch`) {
      const claimed = leases().map((lease) => ({
        lease: { ...lease, status: 'claimed' },
        heartbeatIntervalSeconds: 60,
      }));
      state.work = [];
      return json({ claimed, remaining: 0 });
    }
    if (path.endsWith('/heartbeat-batch')) {
      const ids = JSON.parse(req.body ?? '{}').leaseIds as string[];
      return json({
        ok: [],
        lost: ids.map((leaseId) => ({ leaseId, status: 'accepted' })),
      });
    }
    if (path.endsWith('/instructions')) return json({ userPrompt: 'Do it' });
    if (path.endsWith('/sessions/heartbeat')) return json({ ok: true });
    return undefined as unknown as Response;
  };
  return {
    state,
    handler,
    /** Stops the server: open connections break, new ones get `mode`. */
    stop(mode: Mode) {
      state.mode = mode;
      for (const stream of [...open]) stream.error(new TypeError('terminated'));
      open.clear();
      for (const end of [...waits]) end(new TypeError('terminated'));
    },
    start: () => void (state.mode = 'up'),
  };
}

/** Lets real I/O (files) and promises go on without moving the fake clock. */
async function settle(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i += 1)
    await new Promise((resolve) => setImmediate(resolve));
}

/** Moves the fake clock in steps, so that I/O between timers can finish. */
async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 500) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 500));
    await settle(2);
  }
}

/** The timer of the real clock. */
const realTimeout = globalThis.setTimeout;

/** Moves the fake clock until a condition holds; files get real time. */
async function until(check: () => boolean, ms = MINUTE): Promise<void> {
  for (let left = ms; !check(); left -= 100) {
    if (left <= 0) throw new Error('condition not met in time');
    await vi.advanceTimersByTimeAsync(100);
    await new Promise((resolve) => realTimeout(resolve, 1));
  }
}

/** Starts a command against the fake server. */
function start(
  grow: ReturnType<typeof fakeGrow>,
  argv: string[],
  env: Record<string, string> = { GROWCODES_TOKEN: 'grow_hpt_test' },
) {
  const f = makeRuntime({
    routes: [grow.handler],
    env: { GROWCODES_API_URL: API, GROWCODES_TOKEN_STORE: 'file', ...env },
  });
  f.rt.now = () => Date.now();
  f.rt.sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let interrupt = (): void => undefined;
  f.rt.onInterrupt = (handler) => {
    interrupt = handler;
    return () => undefined;
  };
  const started: string[] = [];
  f.rt.agentSpawner = {
    spawn: (plan) => {
      started.push(plan.env.GROW_LEASE_ID ?? '');
      return {
        pid: 1,
        exited: Promise.resolve({ code: 0 }),
        stderrTail: () => '',
        kill: () => undefined,
      };
    },
  } as AgentSpawner;
  const run = { code: null as number | null };
  const done = main([...argv, '-p', P], f.rt).then((code) => {
    run.code = code;
  });
  return { f, run, done, started, interrupt: () => interrupt() };
}

/** Lines of stderr with a text. */
const lines = (text: string, part: string): string[] =>
  text.split('\n').filter((line) => line.includes(part));

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
    ],
    now: Date.parse('2026-12-28T17:48:00Z'),
  });
});
afterEach(() => {
  vi.useRealTimers();
});

const LOST = 'Connection to Grow lost';
const BACK = 'Connection to Grow is back';
const WAIT_LOOP = ['workflow', 'wait', '--loop'];
const LISTEN = ['listen', '--agent', 'custom', '--exec', 'run-agent'];

describe('workflow wait --loop', () => {
  for (const [transport, argv] of [
    ['event stream', WAIT_LOOP],
    ['long-poll', [...WAIT_LOOP, '--poll']],
  ] as const)
    for (const [name, mode, minutes] of [
      ['cannot be reached', 'unreachable', 5],
      ['answers 502', proxyPage(502), 2],
      ['answers 503', proxyPage(503), 3],
      ['has no route (404 of a proxy)', proxyPage(404), 2],
    ] as const)
      it(`${transport}: goes on when the server ${name} for ${minutes} minutes, and gets work opened meanwhile`, async () => {
        const grow = fakeGrow();
        const { f, run, done } = start(grow, [...argv, '--json=false']);
        await until(() => grow.state.tries.length === 1);
        await pass(20_000);
        grow.stop(mode);
        grow.state.tries = [];
        const away = Date.now();
        await pass(minutes * MINUTE);
        expect(run.code).toBeNull();
        // Growing pauses: many tries at first, then one in 15 to 30 seconds.
        const tries = [away, ...grow.state.tries];
        const pauses = tries.slice(1).map((at, i) => at - tries[i]);
        expect(pauses.length).toBeGreaterThan(minutes * 2);
        expect(pauses.length).toBeLessThan(5 + minutes * 4 + 2);
        expect(Math.max(...pauses)).toBeLessThanOrEqual(31_000);
        expect(Math.min(...pauses.slice(6))).toBeGreaterThanOrEqual(14_000);
        grow.state.work = ['L1'];
        grow.start();
        await until(() => run.code !== null);
        await done;
        expect(run.code).toBe(0);
        expect(f.stdout()).toContain('growcodes workflow claim L1');
        expect(lines(f.stderr(), LOST)).toHaveLength(1);
        expect(lines(f.stderr(), BACK)).toHaveLength(1);
        expect(f.stderr()).not.toContain('<h1>');
      });

  it('starts while the server is away', async () => {
    const grow = fakeGrow();
    grow.stop('unreachable');
    const { f, run, done } = start(grow, WAIT_LOOP);
    await pass(2 * MINUTE);
    expect(run.code).toBeNull();
    grow.start();
    grow.state.work = ['L1'];
    await until(() => run.code !== null);
    await done;
    expect(f.stdout()).toContain('L1');
  });

  it('says it again when the connection is lost a second time', async () => {
    const grow = fakeGrow();
    const { f, run, done } = start(grow, WAIT_LOOP);
    // On a slow computer the first connection takes longer than the pause below.
    await until(() => grow.state.tries.length === 1);
    for (let i = 0; i < 2; i += 1) {
      await until(() => lines(f.stderr(), BACK).length === i);
      await pass(5_000);
      grow.stop('unreachable');
      await pass(MINUTE);
      grow.start();
    }
    await until(() => lines(f.stderr(), BACK).length === 2);
    expect(lines(f.stderr(), LOST)).toHaveLength(2);
    grow.state.work = ['L1'];
    grow.stop('up');
    await until(() => run.code !== null);
    await done;
    // A connection that breaks and opens again at once is no news.
    expect(lines(f.stderr(), LOST)).toHaveLength(2);
  });

  it('uses the long-poll when only the event stream fails', async () => {
    const grow = fakeGrow();
    grow.state.only['/harness/events'] = proxyPage(503);
    const { f, run, done } = start(grow, WAIT_LOOP);
    await until(() => grow.state.tries.length === 4);
    grow.state.work = ['L1'];
    await until(() => run.code !== null);
    await done;
    expect(f.stdout()).toContain('L1');
    expect(f.stderr()).not.toContain(LOST);
  });

  const refusals: Array<[string, () => Response, number, string]> = [
    [
      'signed out',
      () => json({ error: { code: 'invalid_token', message: 'Revoked' } }, 401),
      3,
      'growcodes login',
    ],
    [
      'no rights',
      () => json({ code: 'forbidden', message: 'Not your project' }, 403),
      1,
      'Not your project',
    ],
    [
      'blocked by the plan',
      () => json({ error: { code: 'plan_required' } }, 403),
      4,
      'Upgrade',
    ],
    [
      'wrong project',
      () => json({ code: 'project_not_found', message: 'No project' }, 404),
      1,
      'No project',
    ],
    [
      'version too old',
      () => json({ code: 'upgrade_required', message: 'Update the CLI' }, 426),
      1,
      'Update the CLI',
    ],
  ];
  for (const [name, answer, code, text] of refusals)
    for (const command of [WAIT_LOOP, [...WAIT_LOOP, '--poll'], LISTEN])
      it(`${command.join(' ')}: ends at once when refused after a restart (${name})`, async () => {
        const grow = fakeGrow();
        const { f, run, done } = start(grow, command);
        await until(() => grow.state.tries.length === 1);
        grow.stop('unreachable');
        await pass(2 * MINUTE);
        expect(run.code).toBeNull();
        grow.state.mode = answer;
        await until(() => run.code !== null, 31_000);
        await done;
        expect(run.code).toBe(code);
        expect(f.stderr()).toContain(text);
      });

  for (const argv of [WAIT_LOOP, [...WAIT_LOOP, '--poll'], LISTEN])
    it(`${argv.join(' ')}: respects the wait time of a 429`, async () => {
      const grow = fakeGrow();
      grow.state.mode = () =>
        json({ code: 'rate_limited' }, 429, { 'retry-after': '90' });
      const { run, done, interrupt } = start(grow, argv);
      await until(() => grow.state.tries.length === 1);
      await pass(88_000);
      expect(grow.state.tries).toHaveLength(1);
      await pass(4_000);
      expect(grow.state.tries).toHaveLength(2);
      grow.start();
      grow.state.work = ['L1'];
      if (argv === LISTEN) interrupt();
      await until(() => run.code !== null, 2 * MINUTE);
      await done;
    });

  it('renews the sign-in after the restart; a server that is away does not sign out', async () => {
    const grow = fakeGrow();
    let token: () => Response = () => proxyPage(502)();
    const renewals: Route = (req) =>
      req.url.pathname === `${BASE}/oauth/token` ? token() : undefined;
    const f = makeRuntime({
      routes: [renewals, grow.handler],
      env: { GROWCODES_API_URL: API, GROWCODES_TOKEN_STORE: 'file' },
    });
    f.rt.now = () => Date.now();
    f.rt.sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const { AuthSession } = await import('../src/session.js');
    const { TokenStore } = await import('../src/token-store.js');
    const { ConfigStore } = await import('../src/config-store.js');
    await new AuthSession(
      f.rt,
      API,
      new TokenStore(f.rt, f.configDir),
      new ConfigStore(f.configDir),
    ).saveCredential({
      kind: 'harness_oauth',
      accessToken: 'grow_hat_1',
      refreshToken: 'grow_hrt_1',
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    let code: number | null = null;
    const done = main([...WAIT_LOOP, '-p', P], f.rt).then((c) => (code = c));
    await until(() => f.stderr().includes(LOST), 10 * MINUTE);
    await pass(2 * MINUTE);
    expect(code).toBeNull();
    expect(lines(f.stderr(), LOST)).toHaveLength(1);
    expect(f.stderr()).not.toContain('login');
    token = () =>
      json({
        access_token: 'grow_hat_2',
        refresh_token: 'grow_hrt_2',
        expires_in: 60 * 60,
      });
    await until(() => f.stderr().includes(BACK), 10 * MINUTE);
    // Refused for real: the connection was ended.
    token = () => json({ error: 'invalid_grant' }, 400);
    grow.stop(() => json({ error: { code: 'invalid_token' } }, 401));
    await until(() => code !== null, 10 * MINUTE);
    await done;
    expect(code).toBe(3);
    expect(f.stderr()).toContain('Run `growcodes login`');
  });
});

describe('workflow wait without --loop', () => {
  for (const argv of [[], ['--poll']])
    it(`${argv.join('')} says "wait again" instead of an error when the server goes away`, async () => {
      const grow = fakeGrow();
      const { f, run, done } = start(grow, [
        'workflow',
        'wait',
        '--json',
        ...argv,
      ]);
      await until(() => grow.state.tries.length === 1);
      await pass(10_000);
      grow.stop('unreachable');
      await pass(50_000);
      await done;
      expect(run.code).toBe(0);
      expect(JSON.parse(f.stdout())).toMatchObject({
        leases: [],
        timedOut: true,
        connected: false,
      });
    });

  it('names the next command in plain text', async () => {
    const grow = fakeGrow();
    grow.stop(proxyPage(503));
    const { f, run, done } = start(grow, ['workflow', 'wait']);
    await until(() => run.code !== null);
    await done;
    expect(f.stdout()).toContain('Wait again with: growcodes workflow wait');
  });
});

describe('workflow answers', () => {
  const ANSWERS = ['workflow', 'answers', 'L1'];

  it.each([
    ['cannot be reached', 'unreachable'],
    ['answers 502', proxyPage(502)],
    ['has no route (404 of a proxy)', proxyPage(404)],
  ] as const)(
    '--loop goes on when the server %s for 5 minutes, and gets the answer given after it',
    async (_name, mode) => {
      const grow = fakeGrow();
      const { f, run, done } = start(grow, [...ANSWERS, '--loop']);
      await until(() => grow.state.asked.length === 1);
      await pass(10_000);
      grow.stop(mode);
      await pass(5 * MINUTE);
      expect(run.code).toBeNull();
      expect(grow.state.tries.length).toBeLessThan(30);
      grow.start();
      await until(() => grow.state.asked.length === 2);
      grow.state.answered = true;
      await until(() => run.code !== null, 2 * MINUTE);
      await done;
      expect(run.code).toBe(0);
      expect(f.stdout()).toContain('Answer: Postgres');
      expect(lines(f.stderr(), LOST)).toHaveLength(1);
      expect(lines(f.stderr(), BACK)).toHaveLength(1);
    },
  );

  it('--loop ends at once when it is refused after a restart', async () => {
    const grow = fakeGrow();
    const { f, run, done } = start(grow, [...ANSWERS, '--loop']);
    await until(() => grow.state.asked.length === 1);
    grow.stop(() =>
      json({ code: 'lease_not_holder', message: 'Another app has it' }, 409),
    );
    await until(() => run.code !== null);
    await done;
    expect(run.code).not.toBe(0);
    expect(f.stderr()).toContain('Another app has it');
  });

  it('without --loop says "wait again" and never that nothing is open', async () => {
    const grow = fakeGrow();
    const { f, run, done } = start(grow, [...ANSWERS, '--json']);
    await until(() => grow.state.asked.length === 1);
    await pass(10_000);
    grow.stop('unreachable');
    await pass(50_000);
    await done;
    expect(run.code).toBe(0);
    expect(JSON.parse(f.stdout())).toEqual({
      timedOut: true,
      connected: false,
    });

    grow.stop(proxyPage(503));
    const plain = start(grow, [...ANSWERS, '--timeout', '0']);
    await until(() => plain.run.code !== null);
    expect(plain.f.stdout()).toContain('Your questions stay open');
    expect(plain.f.stdout()).toContain('growcodes workflow answers L1');
  });

  it('without --loop a new try only gets the time that is left', async () => {
    const grow = fakeGrow();
    const { run, done } = start(grow, ANSWERS);
    await until(() => grow.state.asked.length === 1);
    await pass(30_000);
    grow.stop('unreachable');
    grow.start();
    await until(() => run.code !== null);
    await done;
    expect(grow.state.asked).toHaveLength(2);
    expect(grow.state.asked[1]).toBeLessThanOrEqual(20);
  });
});

describe('listen', () => {
  it('survives five minutes without a server and takes the work opened meanwhile', async () => {
    const grow = fakeGrow();
    const { f, run, done, started, interrupt } = start(grow, LISTEN);
    await until(() => f.stderr().includes('Listening'));
    grow.stop(proxyPage(502));
    await pass(5 * MINUTE);
    expect(run.code).toBeNull();
    grow.state.work = ['L1', 'L2'];
    grow.start();
    await until(() => started.length === 2);
    await until(() => lines(f.stderr(), 'output accepted').length === 2);
    // Lost, back, and nothing else about the connection.
    expect(lines(f.stderr(), LOST)).toHaveLength(1);
    expect(lines(f.stderr(), BACK)).toHaveLength(1);
    expect(lines(f.stderr(), 'Listening')).toHaveLength(1);
    expect(f.stderr()).not.toMatch(/failed in|Error|not available/);
    interrupt();
    await settle();
    await done;
    expect(run.code).toBe(0);
  });

  it('reports a claim that fails for minutes once, and claims after it', async () => {
    const grow = fakeGrow();
    grow.state.only['/claim-batch'] = proxyPage(503);
    grow.state.work = ['L1'];
    const { f, done, started, interrupt } = start(grow, LISTEN);
    await pass(3 * MINUTE);
    expect(lines(f.stderr(), 'Claim failed')).toHaveLength(1);
    delete grow.state.only['/claim-batch'];
    await until(() => started.length === 1);
    await until(() => f.stderr().includes('output accepted'));
    interrupt();
    await settle();
    await done;
  });

  it('ends with the reason when a claim is refused', async () => {
    const grow = fakeGrow();
    grow.state.only['/claim-batch'] = () =>
      json({ code: 'forbidden', message: 'No claims for you' }, 403);
    grow.state.work = ['L1'];
    const { f, run, done } = start(grow, LISTEN);
    await until(() => run.code !== null);
    await done;
    expect(run.code).toBe(1);
    expect(f.stderr()).toContain('No claims for you');
  });

  it.each(['away', 'hanging'])(
    'stops at once on a signal while the server is %s',
    async (how) => {
      const grow = fakeGrow();
      const { f, run, done, interrupt } = start(grow, LISTEN);
      await until(() => f.stderr().includes('Listening'));
      if (how === 'away') {
        grow.stop('unreachable');
        await pass(2 * MINUTE);
      } else {
        grow.state.only['/sessions/heartbeat'] = () =>
          new Promise<Response>(() => undefined) as unknown as Response;
        grow.state.only['/harness/events'] = proxyPage(502);
        grow.stop('up');
        await pass(5_000);
      }
      const at = Date.now();
      interrupt();
      await settle(20);
      expect(run.code).toBe(0);
      expect(Date.now()).toBe(at);
      await done;
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

it('a local problem is not taken for a lost connection', async () => {
  const seen: string[] = [];
  const stream = new HarnessEventStream({
    apiUrl: API,
    fetch,
    tokens: {
      getToken: () => Promise.reject(new Error('EACCES')),
      refreshAfterUnauthorized: async () => null,
    },
    projectIds: null,
    monitor: new ConnectionMonitor((name) => seen.push(name)),
    probe: async () => false,
    sleep: async () => undefined,
  });
  expect(await stream.run({}, new AbortController().signal)).toBe(
    'unsupported',
  );
  expect(seen).toEqual([]);
});

describe('which failures pass', () => {
  const failure = (status?: number, code = 'x', exit = 1): CliError =>
    new CliError('m', code, exit, { status });

  it('tells an outage from a refusal', () => {
    for (const status of [undefined, 408, 429, 500, 502, 503, 504, 522, 530])
      expect(isOutage(failure(status))).toBe(true);
    for (const status of [400, 401, 403, 404, 409, 410, 426])
      expect(isOutage(failure(status))).toBe(false);
    expect(isOutage(failure(404, 'http_404'))).toBe(true);
    expect(isOutage(failure(503, 'x', 3))).toBe(false);
    expect(isOutage(failure(undefined, 'x', 2))).toBe(false);
    expect(isOutage(new TypeError('a bug'))).toBe(false);
  });

  it('pauses 1 to 30 seconds with a random part, or as long as the server asks', () => {
    const full = [0, 1, 2, 3, 4, 5, 99].map((n) => reconnectDelay(n, () => 1));
    expect(full).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
    expect(reconnectDelay(5, () => 0)).toBe(15_000);
    const asked = new CliError('m', 'x', 1, { retryAfterMs: 45_000 });
    expect(reconnectDelay(0, () => 0, asked)).toBe(45_000);
    expect(retryAfterMs('7')).toBe(7000);
    expect(
      retryAfterMs(new Date(Date.now() + 9000).toUTCString()),
    ).toBeGreaterThan(7000);
    expect(retryAfterMs('soon')).toBeUndefined();
    expect(retryAfterMs(null)).toBeUndefined();
  });

  it('reports each change once, in one short line without a proxy page', () => {
    const seen: unknown[] = [];
    const monitor = new ConnectionMonitor((name, data) =>
      seen.push([name, data.message]),
    );
    monitor.answered();
    monitor.failed(new CliError('<html>\n…', 'http_502', 1, { status: 502 }));
    monitor.failed(new CliError('x', 'network_error', 1));
    monitor.answered();
    monitor.answered();
    expect(seen).toEqual([
      ['connection_lost', 'Grow answered with HTTP 502'],
      ['connection_back', undefined],
    ]);
  });
});
