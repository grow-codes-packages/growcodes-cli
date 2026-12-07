/**
 * `workflow runs`, `workflow stop`, `workflow wait` and `spec review`.
 */
import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import {
  API,
  BASE,
  json,
  makeRuntime,
  route,
  type FakeOptions,
} from './helpers.js';

const P = 'proj-1';
const PERSONAL = 'grow_hpt_PERSONALSECRET123';

/** Runs the CLI against fake routes, logged in with a personal token via env. */
async function cli(argv: string[], options: FakeOptions = {}) {
  const f = makeRuntime({
    ...options,
    env: {
      GROWCODES_API_URL: API,
      GROWCODES_TOKEN_STORE: 'file',
      GROWCODES_TOKEN: PERSONAL,
      ...(options.env ?? {}),
    },
  });
  const code = await main(argv, f.rt);
  return { code, f, out: f.stdout(), err: f.stderr() };
}

const heartbeat = route(
  'POST',
  `${BASE}/harness/sessions/heartbeat`,
  () => new Response(null, { status: 204 }),
);

const run = {
  executionId: 'exec-1',
  workflowId: 'wf-1',
  workflowName: 'System Design',
  stepKey: 'system-design',
  status: 'running',
  startedAt: '2026-12-07T10:00:00Z',
  finishedAt: null,
  parentExecutionId: null,
  waitingForHarness: true,
  claimableLeases: 1,
};

const lease = {
  leaseId: 'L1',
  status: 'claimable',
  createdAt: '2026-12-07T10:01:00Z',
  workflowName: 'System Design',
  nodeLabel: 'Design services',
  stepKey: 'system-design',
  attempt: 1,
};

describe('workflow runs', () => {
  it('lists recent runs by default and active runs with --active', async () => {
    const seen: Array<string | null> = [];
    const routes = [
      route('GET', `${BASE}/projects/${P}/workflows/runs`, (req) => {
        seen.push(req.url.search);
        return json({ runs: [run] });
      }),
    ];
    const plain = await cli(['workflow', 'runs', '-p', P], { routes });
    expect(plain.code).toBe(0);
    expect(plain.out).toContain('exec-1');
    expect(plain.out).toContain('WAITINGFORHARNESS');
    const active = await cli(
      ['workflow', 'runs', '--active', '--limit', '5', '-p', P, '--json'],
      { routes },
    );
    expect(JSON.parse(active.out)).toEqual({ runs: [run] });
    expect(seen).toEqual(['?status=recent', '?status=active&limit=5']);
    expect(
      (await cli(['workflow', 'runs', '--limit', '51', '-p', P], { routes }))
        .code,
    ).toBe(2);
  });
});

describe('workflow stop', () => {
  it('needs --yes, sends confirm and the reason, and checks the reason length', async () => {
    const bodies: unknown[] = [];
    const routes = [
      route(
        'POST',
        `${BASE}/projects/${P}/workflows/runs/exec-1/stop`,
        (req) => {
          bodies.push(JSON.parse(req.body ?? '{}'));
          return json({ executionId: 'exec-1', status: 'cancelled' });
        },
      ),
    ];
    const refused = await cli(['workflow', 'stop', 'exec-1', '-p', P], {
      routes,
    });
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('--yes');
    expect(bodies).toEqual([]);

    const stopped = await cli(
      [
        'workflow',
        'stop',
        'exec-1',
        '--reason',
        'Wrong input',
        '--yes',
        '-p',
        P,
      ],
      { routes },
    );
    expect(stopped.code).toBe(0);
    expect(stopped.out).toContain('Stopped exec-1 (cancelled)');
    const bare = await cli(['workflow', 'stop', 'exec-1', '-y', '-p', P], {
      routes,
    });
    expect(bare.code).toBe(0);
    expect(bodies).toEqual([
      { confirm: true, reason: 'Wrong input' },
      { confirm: true },
    ]);

    const long = await cli(
      [
        'workflow',
        'stop',
        'exec-1',
        '--reason',
        'x'.repeat(201),
        '--yes',
        '-p',
        P,
      ],
      { routes },
    );
    expect(long.code).toBe(2);
    expect((await cli(['workflow', 'stop', '--yes', '-p', P])).code).toBe(2);
  });
});

describe('workflow wait', () => {
  it('waits once with the default timeout and prints the claim command when work arrives', async () => {
    const seen: string[] = [];
    const routes = [
      heartbeat,
      route('GET', `${BASE}/projects/${P}/harness/nodes/wait`, (req) => {
        seen.push(req.url.search);
        return json({
          leases: [lease],
          timedOut: false,
          activeRuns: 1,
          waitingForHarness: 1,
        });
      }),
    ];
    const r = await cli(['workflow', 'wait', '-p', P], { routes });
    expect(r.code).toBe(0);
    expect(r.out).toContain('Work is waiting');
    expect(r.out).toContain('growcodes workflow claim L1');
    expect(seen).toEqual(['?timeoutSeconds=50']);
  });

  it('reports an empty wait, and validates --timeout', async () => {
    const routes = [
      heartbeat,
      route('GET', `${BASE}/projects/${P}/harness/nodes/wait`, () =>
        json({
          leases: [],
          timedOut: true,
          activeRuns: 0,
          waitingForHarness: 0,
        }),
      ),
    ];
    const r = await cli(
      ['workflow', 'wait', '--timeout', '5', '-p', P, '--json'],
      { routes },
    );
    expect(JSON.parse(r.out)).toMatchObject({
      leases: [],
      timedOut: true,
      waits: 1,
    });
    for (const bad of ['0', '56', '2.5']) {
      expect(
        (await cli(['workflow', 'wait', '--timeout', bad, '-p', P], { routes }))
          .code,
      ).toBe(2);
    }
  });

  it('--loop waits again until work arrives, pausing between early empty answers', async () => {
    const answers = [
      { leases: [], timedOut: true, activeRuns: 1, waitingForHarness: 0 },
      { leases: [], timedOut: true, activeRuns: 1, waitingForHarness: 0 },
      { leases: [lease], timedOut: false, activeRuns: 1, waitingForHarness: 1 },
    ];
    const routes = [
      heartbeat,
      route('GET', `${BASE}/projects/${P}/harness/nodes/wait`, () =>
        json(answers.shift()),
      ),
    ];
    const r = await cli(
      ['workflow', 'wait', '--loop', '--timeout', '10', '-p', P, '--json'],
      { routes },
    );
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({
      leases: [{ leaseId: 'L1' }],
      waits: 3,
    });
    expect(r.err).toBe('');
    answers.push(
      { leases: [], timedOut: true, activeRuns: 1, waitingForHarness: 0 },
      { leases: [lease], timedOut: false, activeRuns: 1, waitingForHarness: 1 },
    );
    const plain = await cli(['workflow', 'wait', '--loop', '-p', P], {
      routes,
    });
    expect(plain.err).toContain('No work yet after 1 wait(s)');
    expect(plain.out).toContain('growcodes workflow claim L1');
    // The fake clock only moves by sleeping: two early empty answers, two pauses.
    expect(r.f.clock.now - Date.parse('2026-12-07T12:00:00Z')).toBe(4_000);
  });

  it('--loop --max-waits stops after that many empty waits', async () => {
    let calls = 0;
    const routes = [
      heartbeat,
      route('GET', `${BASE}/projects/${P}/harness/nodes/wait`, () => {
        calls += 1;
        return json({
          leases: [],
          timedOut: true,
          activeRuns: 0,
          waitingForHarness: 0,
        });
      }),
    ];
    const r = await cli(
      ['workflow', 'wait', '--loop', '--max-waits', '3', '-p', P],
      { routes },
    );
    expect(r.code).toBe(0);
    expect(calls).toBe(3);
    expect(r.out).toContain('No work yet');
    expect(
      (
        await cli(['workflow', 'wait', '--loop', '--max-waits', '0', '-p', P], {
          routes,
        })
      ).code,
    ).toBe(2);
  });
});

describe('spec review', () => {
  it('prints the score, gaps and questions, and points to brainstorming when thin', async () => {
    const review = {
      completeness: 25,
      level: 'thin',
      gaps: [{ topic: 'user roles', why: 'No roles are described' }],
      questions: ['Who uses the product?'],
      counts: { domains: 1, facts: 2, features: 0, summaryChars: 80 },
      describeDone: false,
    };
    const routes = [
      route('GET', `${BASE}/projects/${P}/specification/review`, () =>
        json(review),
      ),
    ];
    const plain = await cli(['spec', 'review', '-p', P], { routes });
    expect(plain.code).toBe(0);
    expect(plain.out).toContain('Specification: thin (25/100)');
    expect(plain.out).toContain('- user roles: No roles are described');
    expect(plain.out).toContain('- Who uses the product?');
    expect(plain.out).toContain('grow-brainstorm-specification');
    const asJson = await cli(['spec', 'review', '-p', P, '--json'], {
      routes,
    });
    expect(JSON.parse(asJson.out)).toEqual(review);
    const rich = await cli(['spec', 'review', '-p', P], {
      routes: [
        route('GET', `${BASE}/projects/${P}/specification/review`, () =>
          json({ ...review, level: 'rich', gaps: [], questions: [] }),
        ),
      ],
    });
    expect(rich.out).not.toContain('grow-brainstorm-specification');
  });
});
