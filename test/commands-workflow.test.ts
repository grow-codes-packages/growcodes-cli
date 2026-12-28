import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import {
  API,
  BASE,
  json,
  makeRuntime,
  route,
  type FakeOptions,
  type Route,
} from './helpers.js';

const P = 'proj-1';
const PERSONAL = 'grow_hpt_PERSONALSECRET123';

/** Runs the CLI against fake routes, logged in with a personal token via env. */
async function cli(
  argv: string[],
  options: FakeOptions & { token?: string | null } = {},
) {
  const { token = PERSONAL, ...rest } = options;
  const f = makeRuntime({
    ...rest,
    env: {
      GROWCODES_API_URL: API,
      GROWCODES_TOKEN_STORE: 'file',
      ...(token ? { GROWCODES_TOKEN: token } : {}),
      ...(rest.env ?? {}),
    },
  });
  const code = await main(argv, f.rt);
  return { code, f, out: f.stdout(), err: f.stderr() };
}

/** Asserts no token ever appears in output. */
function noSecrets(text: string): void {
  expect(text).not.toMatch(/grow_(hat|hrt|hpt|upk)_[A-Za-z0-9]{4,}/);
}

describe('workflow commands', () => {
  const lease = (id: string, createdAt: string, status = 'claimable') => ({
    leaseId: id,
    status,
    createdAt,
    workflowName: 'Setup',
    nodeLabel: 'Design',
    stepKey: 's',
    attempt: 1,
  });

  it('next picks the oldest claimable lease; --claim claims and fetches instructions', async () => {
    const routes = [
      route('GET', `${BASE}/projects/${P}/harness/nodes`, () =>
        json({
          items: [
            lease('b', '2026-12-07T10:00:00Z'),
            lease('a', '2026-12-07T09:00:00Z'),
            lease('c', '2026-12-07T08:00:00Z', 'claimed'),
          ],
        }),
      ),
      route(
        'POST',
        `${BASE}/harness/sessions/heartbeat`,
        () => new Response(null, { status: 204 }),
      ),
      route('POST', `${BASE}/projects/${P}/harness/nodes/a/claim`, () =>
        json({
          lease: lease('a', 'x', 'claimed'),
          heartbeatIntervalSeconds: 60,
        }),
      ),
      route('GET', `${BASE}/projects/${P}/harness/nodes/a/instructions`, () =>
        json({ leaseId: 'a', userPrompt: 'Do it' }),
      ),
    ];
    expect(
      (await cli(['workflow', 'next', '-p', P], { routes })).out,
    ).toContain('growcodes workflow claim a');
    const claimed = JSON.parse(
      (
        await cli(['workflow', 'next', '--claim', '-p', P, '--json'], {
          routes,
        })
      ).out,
    );
    expect(claimed).toMatchObject({
      heartbeatIntervalSeconds: 60,
      instructions: { userPrompt: 'Do it' },
    });
    const none = await cli(['workflow', 'next', '-p', P], {
      routes: [
        route('GET', `${BASE}/projects/${P}/harness/nodes`, () => json([])),
      ],
    });
    expect(none.out).toContain('No claimable nodes');
  });

  it('nodes validates --status; claim/heartbeat/release/fail hit lease endpoints', async () => {
    const routes = [
      route('GET', `${BASE}/projects/${P}/harness/nodes`, (req) =>
        json([lease(String(req.url.searchParams.get('status')), 't')]),
      ),
      route(
        'POST',
        `${BASE}/harness/sessions/heartbeat`,
        () => new Response(null, { status: 204 }),
      ),
      route(
        'POST',
        /\/harness\/nodes\/L1\/(claim|heartbeat|release|fail)$/,
        (req) =>
          json({
            path: req.url.pathname.split('/').pop(),
            body: JSON.parse(req.body ?? '{}'),
          }),
      ),
    ];
    expect(
      (
        await cli(['workflow', 'nodes', '-p', P, '--status', 'claimed'], {
          routes,
        })
      ).out,
    ).toContain('claimed');
    expect(
      (
        await cli(['workflow', 'nodes', '-p', P, '--status', 'weird'], {
          routes,
        })
      ).code,
    ).toBe(2);
    for (const action of ['claim', 'heartbeat', 'release']) {
      expect(
        JSON.parse(
          (await cli(['workflow', action, 'L1', '-p', P, '--json'], { routes }))
            .out,
        ).path,
      ).toBe(action);
    }
    expect(
      JSON.parse(
        (
          await cli(
            [
              'workflow',
              'fail',
              'L1',
              '-p',
              P,
              '--reason',
              'blocked',
              '--json',
            ],
            { routes },
          )
        ).out,
      ).body,
    ).toEqual({ reason: 'blocked' });
    expect(
      (await cli(['workflow', 'fail', 'L1', '-p', P], { routes })).code,
    ).toBe(2);
    expect((await cli(['workflow', 'claim', '-p', P], { routes })).code).toBe(
      2,
    );
  });

  it('submit sends parsed JSON output; rejection exits 1 with errors', async () => {
    const answers = [
      json(
        {
          accepted: false,
          errors: [{ path: '/services', message: 'required' }],
        },
        200,
        { 'x-trace-id': 'a'.repeat(32) },
      ),
      json({ accepted: true, nextLeaseId: 'L2' }),
    ];
    const bodies: unknown[] = [];
    const routes = [
      route('POST', `${BASE}/projects/${P}/harness/nodes/L1/submit`, (req) => {
        bodies.push(JSON.parse(req.body ?? '{}'));
        return answers.shift() as Response;
      }),
    ];
    const rejected = await cli(
      ['workflow', 'submit', 'L1', '-p', P, '--file', '-', '--json'],
      { routes, stdin: '{"a":1}' },
    );
    expect(rejected.code).toBe(1);
    expect(JSON.parse(rejected.err).error).toMatchObject({
      code: 'node_output_invalid',
      details: [{ path: '/services', message: 'required' }],
      traceId: 'a'.repeat(32),
    });
    const ok = await cli(
      ['workflow', 'submit', 'L1', '-p', P, '--file', '-', '--format', 'text'],
      { routes, stdin: '{"a":1}' },
    );
    expect(ok.out).toContain('Next lease: L2');
    expect(bodies).toEqual([{ output: { a: 1 } }, { output: '{"a":1}' }]);
    expect(
      (
        await cli(
          [
            'workflow',
            'submit',
            'L1',
            '-p',
            P,
            '--file',
            '-',
            '--format',
            'json',
          ],
          { routes, stdin: 'x' },
        )
      ).code,
    ).toBe(2);
  });

  describe('questions to the project owner', () => {
    const questions = `${BASE}/projects/${P}/harness/nodes/L1/questions`;
    const open = {
      questionId: 'Q1',
      mine: true,
      kind: 'decision',
      status: 'open',
      question: 'Which database?',
      reason: 'The data model',
      options: [],
      recommendedOptionId: null,
      recommendationReason: null,
      answer: null,
      askedAt: '2026-12-28T09:00:00Z',
    };
    const answered = {
      ...open,
      status: 'answered',
      answer: {
        optionId: 'pg',
        optionLabel: 'Postgres',
        text: 'version 18',
        answeredAt: '2026-12-28T10:00:00Z',
      },
    };

    it('ask sends the question with choices, from flags or a file', async () => {
      const bodies: unknown[] = [];
      const routes = [
        route('POST', questions, (req) => {
          bodies.push(JSON.parse(req.body ?? '{}'));
          return json({ question: open, existing: bodies.length > 1 });
        }),
      ];
      const ask = (argv: string[], stdin?: string) =>
        cli(['workflow', 'ask', 'L1', '-p', P, ...argv], { routes, stdin });
      const text = ['--question', 'Which database?', '--reason', 'The model'];
      const options = ['--option', 'pg=Postgres', '--option', 'my=My=SQL'];
      const first = await ask([...text, ...options, '--recommend', 'pg']);
      expect(first.out).toContain('[open] Q1: Which database?');
      expect(first.out).toContain('growcodes workflow answers L1 --loop');
      const file = {
        question: 'Drop the table?',
        reason: 'It is empty',
        recommendedOptionId: 'approve',
      };
      const second = await ask(
        ['--file', '-', '--approval', '--reason', 'Not used'],
        JSON.stringify(file),
      );
      expect(second.out).toContain('asked before');
      expect(bodies).toEqual([
        {
          question: 'Which database?',
          reason: 'The model',
          options: [
            { id: 'pg', label: 'Postgres' },
            { id: 'my', label: 'My=SQL' },
          ],
          recommendedOptionId: 'pg',
        },
        { ...file, kind: 'approval', reason: 'Not used' },
      ]);
      for (const wrong of [
        text.slice(2),
        text.slice(0, 2),
        [...text, '--option', 'pg=Postgres'],
        [...text, '--option', 'Postgres', '--option', 'b=B'],
        [...text, '--option', 'PG=Postgres', '--option', 'b=B'],
        [...text, ...options, '--recommend', 'x'],
        [...text, ...options, '--approval'],
        ['--file', '-'],
      ])
        expect((await ask(wrong, '[]')).code, wrong.join(' ')).toBe(2);
      expect(bodies).toHaveLength(2);
    });

    it('answers waits once, or with --loop until an answer arrives', async () => {
      const bodies: unknown[] = [];
      const none = { questions: [open], openCount: 1, timedOut: true };
      const results: unknown[] = [];
      const routes = [
        route('POST', `${questions}/wait`, (req) => {
          bodies.push(JSON.parse(req.body ?? '{}'));
          return json(results.shift());
        }),
      ];
      const answers = (...argv: string[]) =>
        cli(['workflow', 'answers', 'L1', '-p', P, ...argv], { routes });
      results.push(none);
      const once = await answers('--timeout', '0');
      expect(once.code).toBe(0);
      expect(once.out).toContain('1 question(s) wait for the owner');
      results.push(none, none, {
        questions: [answered],
        openCount: 0,
        timedOut: false,
      });
      const loop = await answers('--loop');
      expect(loop.err.match(/No answer yet/g)).toHaveLength(2);
      expect(loop.out).toContain('Answer: Postgres (pg). Note: version 18');
      expect(bodies).toEqual([
        { timeoutSeconds: 0 },
        ...Array(3).fill({ timeoutSeconds: 50 }),
      ]);
      // Another question is still open: the new answer ends the loop.
      results.push({
        questions: [answered, open],
        openCount: 1,
        timedOut: false,
      });
      const some = await answers('--loop', '--json');
      expect(JSON.parse(some.out)).toMatchObject({ openCount: 1 });
      // Nothing is open any more: no endless wait.
      results.push({ questions: [], openCount: 0, timedOut: true });
      expect((await answers('--loop')).out).toContain('asked nothing');
      expect((await answers('--timeout', '56')).code).toBe(2);
      expect((await answers('--timeout', '1.5')).code).toBe(2);
    });

    it('withdraw needs a reason; instructions show the answers', async () => {
      const routes = [
        route('POST', `${questions}/Q1/withdraw`, (req) => {
          expect(JSON.parse(req.body ?? '{}')).toEqual({ reason: 'Solved' });
          return json({ question: { ...open, status: 'withdrawn' } });
        }),
        route(
          'GET',
          `${BASE}/projects/${P}/harness/nodes/L1/instructions`,
          () => json({ leaseId: 'L1', ownerQuestions: [answered] }),
        ),
      ];
      const withdraw = ['workflow', 'withdraw', 'L1', 'Q1', '-p', P];
      expect((await cli(withdraw, { routes })).code).toBe(2);
      const done = await cli([...withdraw, '--reason', 'Solved'], { routes });
      expect(done.out).toContain('Took back question Q1.');
      const shown = await cli(['workflow', 'instructions', 'L1', '-p', P], {
        routes,
      });
      expect(shown.out).toContain('Answer: Postgres (pg). Note: version 18');
    });
  });

  it('call-tool posts arguments to the node-tool bridge and maps failures', async () => {
    const bodies: unknown[] = [];
    const answers = [
      json({ ok: true, result: { saved: 3 } }),
      json({
        ok: false,
        result: null,
        error: { code: 'tool_not_allowed', message: 'Not a node tool' },
      }),
    ];
    const routes = [
      route(
        'POST',
        `${BASE}/projects/${P}/harness/nodes/L1/tools/save_services`,
        (req) => {
          bodies.push(JSON.parse(req.body ?? '{}'));
          return answers.shift() as Response;
        },
      ),
    ];
    const ok = await cli(
      [
        'workflow',
        'call-tool',
        'L1',
        'save_services',
        '-p',
        P,
        '--args',
        '{"items":[1]}',
        '--json',
      ],
      { routes },
    );
    expect(JSON.parse(ok.out)).toEqual({ ok: true, result: { saved: 3 } });
    const bad = await cli(
      [
        'workflow',
        'call-tool',
        'L1',
        'save_services',
        '-p',
        P,
        '--args',
        '-',
        '--json',
      ],
      { routes, stdin: '{}' },
    );
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.err).error.code).toBe('tool_not_allowed');
    expect(bodies).toEqual([{ arguments: { items: [1] } }, { arguments: {} }]);
    expect(
      (
        await cli(['workflow', 'call-tool', 'L1', 'bad/name', '-p', P], {
          routes,
        })
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(
          ['workflow', 'call-tool', 'L1', 'x', '-p', P, '--args', '[1]'],
          { routes },
        )
      ).code,
    ).toBe(2);
  });

  it('instructions render as text; list/start/run call workflow endpoints', async () => {
    const routes = [
      route('GET', `${BASE}/projects/${P}/harness/nodes/L1/instructions`, () =>
        json({
          leaseId: 'L1',
          systemPrompt: 'SYS',
          userPrompt: 'TASK',
          inputs: { a: 1 },
          outputSchema: null,
          allowedTools: [],
          nodeTools: [
            {
              name: 'save_services',
              description: 'Save services',
              inputSchema: {},
            },
          ],
          workspace: { target: 'sandbox', sandboxId: null, rootPath: '/w' },
          postChecks: ['schema'],
          skillHint: 'grow-system-design',
        }),
      ),
      route('GET', `${BASE}/projects/${P}/workflows`, () =>
        json([{ stepKey: 'design' }]),
      ),
      route(
        'POST',
        `${BASE}/projects/${P}/workflows/steps/design/start`,
        (req) =>
          json({ executionId: 'e1', body: JSON.parse(req.body ?? '{}') }),
      ),
      route('GET', `${BASE}/projects/${P}/workflows/runs/e1`, () =>
        json({ status: 'running' }),
      ),
    ];
    const text = (
      await cli(['workflow', 'instructions', 'L1', '-p', P], { routes })
    ).out;
    expect(text).toContain('# Task\nTASK');
    expect(text).toContain('(free text)');
    expect(text).toContain('- save_services: Save services');
    expect(text).toContain('# Skill: grow-system-design');
    expect(
      (await cli(['workflow', 'list', '-p', P], { routes })).out,
    ).toContain('design');
    expect(
      (await cli(['workflow', 'start', 'design', '-p', P], { routes })).out,
    ).toContain('e1');
    expect(
      JSON.parse(
        (
          await cli(['workflow', 'start', 'design', '-p', P, '--json'], {
            routes,
          })
        ).out,
      ).body,
    ).toEqual({ action: 'start' });
    expect(
      JSON.parse(
        (
          await cli(
            ['workflow', 'start', 'design', '-p', P, '--retry', '--json'],
            { routes },
          )
        ).out,
      ).body,
    ).toEqual({ action: 'retry' });
    expect(
      JSON.parse(
        (
          await cli(
            ['workflow', 'start', 'design', '-p', P, '--rerun', '--json'],
            { routes },
          )
        ).out,
      ).body,
    ).toEqual({ action: 'rerun' });
    expect(
      (
        await cli(
          ['workflow', 'start', 'design', '-p', P, '--retry', '--rerun'],
          { routes },
        )
      ).code,
    ).toBe(2);
    expect(
      (await cli(['workflow', 'run', 'e1', '-p', P], { routes })).out,
    ).toContain('running');
  });
});

describe('config and connect via main', () => {
  it('config set/show/unset never shows tokens', async () => {
    const f = makeRuntime({ env: { GROWCODES_TOKEN: PERSONAL } });
    expect(
      await main(
        ['config', 'set', 'api-url', 'https://api.staging.grow.codes/'],
        f.rt,
      ),
    ).toBe(0);
    expect(await main(['config', 'show', '--json'], f.rt)).toBe(0);
    const shown = JSON.parse(f.stdout().split('\n').slice(1).join('\n'));
    expect(shown.apiUrl).toBe('https://api.staging.grow.codes');
    noSecrets(f.stdout());
    expect(
      await main(['config', 'set', 'api-url', 'http://evil.example'], f.rt),
    ).toBe(2);
    expect(await main(['config', 'set', 'color', 'x'], f.rt)).toBe(2);
    expect(await main(['config', 'unset', 'api-url'], f.rt)).toBe(0);
  });

  it('connect codex --dry-run reports without writing', async () => {
    const r = await cli([
      'connect',
      'codex',
      '--dry-run',
      '--no-skills',
      '--json',
    ]);
    const report = JSON.parse(r.out);
    expect(report).toMatchObject({
      harness: 'codex',
      mode: 'proxy',
      dryRun: true,
    });
    expect(fs.existsSync(path.join(r.f.home, '.codex', 'config.toml'))).toBe(
      false,
    );
    expect((await cli(['connect', 'codex', '--mode', 'cloud'])).code).toBe(2);
    expect(
      (await cli(['connect', 'codex', '--mcp-url', 'http://evil.example/mcp']))
        .code,
    ).toBe(2);
  });
});
