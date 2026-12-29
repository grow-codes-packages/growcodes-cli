import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isHeldBy, shortSpan } from '../src/commands/workflow-heartbeat.js';
import { CliError } from '../src/errors.js';
import {
  LifeSignalLoop,
  type LoopOptions,
  type ProgressSource,
} from '../src/life-signal/loop.js';
import { LeaseNotes } from '../src/life-signal/notes.js';
import {
  appAbove,
  findApp,
  isShell,
  parseProcessList,
} from '../src/life-signal/parent.js';
import { ProgressFile } from '../src/life-signal/progress-file.js';
import { decodeText, parseProgress } from '../src/life-signal/progress.js';
import { main } from '../src/main.js';
import type { HarnessNodeLease } from '../src/wire-types.js';
import {
  API,
  BASE,
  json,
  makeRuntime,
  route,
  tempDir,
  type FakeOptions,
  type FakeRuntime,
} from './helpers.js';

const P = 'proj-1';
const NODES = `${BASE}/projects/${P}/harness/nodes`;
const MINUTE = 60_000;

/** Runs the CLI against fake routes with a personal token. */
async function cli(
  argv: string[],
  options: FakeOptions = {},
  prepare?: (f: FakeRuntime) => void,
) {
  const f = makeRuntime({
    ...options,
    env: {
      GROWCODES_API_URL: API,
      GROWCODES_TOKEN_STORE: 'file',
      GROWCODES_TOKEN: 'grow_hpt_PERSONALSECRET123',
      ...options.env,
    },
  });
  prepare?.(f);
  const code = await main(argv, f.rt);
  return { code, f, out: f.stdout(), err: f.stderr() };
}

/** Bodies of the calls to a path. */
function bodies(f: FakeRuntime, suffix: string): unknown[] {
  return f.requests
    .filter((r) => r.url.pathname.endsWith(suffix))
    .map((r) => JSON.parse(r.body ?? 'null'));
}

/** One call of the loop to the fake API. */
interface Call {
  at: number;
  method: string;
  path: string;
  body: any;
}

/** A loop with a fake clock and API. */
function makeLoop(
  options: Partial<LoopOptions> & {
    answer?: (call: Call, calls: Call[]) => unknown;
  } = {},
) {
  const clock = { now: 1_000_000 };
  const start = clock.now;
  const calls: Call[] = [];
  const warnings: string[] = [];
  const { answer, ...rest } = options;
  const notes = rest.notes ?? new LeaseNotes(tempDir());
  const loop = new LifeSignalLoop({
    api: {
      async request<T>(method: string, p: string, o: any = {}): Promise<T> {
        const call = {
          at: clock.now - start,
          method,
          path: p.replace('nodes', ''),
          body: o.body,
        };
        calls.push(call);
        const result = answer?.(call, calls);
        if (result instanceof Error) throw result;
        return (result ?? { ok: call.body?.leaseIds, lost: [] }) as T;
      },
    },
    nodesPath: 'nodes',
    projectId: P,
    leaseIds: ['L1'],
    intervalMs: MINUTE,
    noWorkMs: 30 * MINUTE,
    notes,
    appGone: () => false,
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms;
    },
    warn: (line) => warnings.push(line),
    random: () => 0,
    ...rest,
  });
  return {
    loop,
    calls,
    warnings,
    notes,
    clock,
    elapsed: () => clock.now - start,
    batches: () => calls.filter((c) => c.path === '/heartbeat-batch'),
  };
}

/** Answer of a batch in which jobs are lost. */
const lost = (leaseId: string, status: string) => ({
  ok: [],
  lost: [{ leaseId, status }],
});

/** A failure as the HTTP client throws it. */
const failure = (status?: number, retryAfterMs?: number, code = 'x') =>
  new CliError('failed', code, 1, { status, retryAfterMs });

describe('the loop of life signals', () => {
  it('sends one signal per interval for all jobs and ends when the last one ended', async () => {
    const t = makeLoop({
      leaseIds: ['L1', 'L2', 'L1'],
      answer: (call, calls) =>
        calls.length === 2
          ? { ok: ['L2'], lost: [{ leaseId: 'L1', status: 'accepted' }] }
          : calls.length === 4
            ? { ok: [], lost: [{ leaseId: 'L2', status: 'accepted' }] }
            : undefined,
    });
    expect(await t.loop.run()).toEqual({
      reason: 'ended',
      ended: [
        { leaseId: 'L1', status: 'accepted' },
        { leaseId: 'L2', status: 'accepted' },
      ],
      held: [],
    });
    expect(t.calls.map((c) => c.at)).toEqual([
      0,
      MINUTE,
      2 * MINUTE,
      3 * MINUTE,
    ]);
    expect(t.calls[0].body).toEqual({ leaseIds: ['L1', 'L2'] });
    expect(t.calls[2].body).toEqual({ leaseIds: ['L2'] });
    expect(t.warnings).toEqual([]);
  });

  it('names a lost job at once and keeps the others alive', async () => {
    const t = makeLoop({
      leaseIds: ['L1', 'L2'],
      answer: (_, calls) =>
        calls.length === 1
          ? { ok: ['L2'], lost: [{ leaseId: 'L1', status: 'cancelled' }] }
          : lost('L2', 'expired'),
    });
    const end = await t.loop.run();
    expect(end.reason).toBe('ended');
    expect(t.warnings).toEqual([
      'Job L1 was cancelled. Stop working on it and do not submit it.',
    ]);
  });

  it('a job of another sign-in: says how to keep it alive', async () => {
    const r = await cli(['workflow', 'heartbeat', 'L1', '--loop', '-p', P], {
      routes: [
        route('POST', `${NODES}/heartbeat-batch`, () =>
          json(lost('L1', 'claimed')),
        ),
      ],
    });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/another sign-in.*grow_heartbeat_nodes/);
    expect(r.out.trim().split('\n')).toHaveLength(1);
  });

  it('ends after 30 minutes without a sign of work', async () => {
    const t = makeLoop({
      answer: (call) =>
        call.method === 'GET'
          ? { leases: [{ leaseId: 'L1', lastHeartbeatAt: 'same' }] }
          : undefined,
    });
    expect(await t.loop.run()).toEqual({
      reason: 'no_work',
      ended: [],
      held: ['L1'],
    });
    expect(t.elapsed()).toBe(30 * MINUTE);
    // Grow is asked about work only in the second half of the time.
    expect(t.calls.find((c) => c.method === 'GET')?.at).toBe(15 * MINUTE);
  });

  it('goes on while Grow sees work of the agent or a helper', async () => {
    let gets = 0;
    const t = makeLoop({
      answer: (call) => {
        if (call.method !== 'GET') return undefined;
        gets += 1;
        // Another life signal between ours, for the first two hours.
        const at = call.at < 120 * MINUTE ? String(gets) : 'same';
        return { leases: [{ leaseId: 'L1', lastHeartbeatAt: at }] };
      },
    });
    expect((await t.loop.run()).reason).toBe('no_work');
    expect(t.elapsed()).toBeGreaterThanOrEqual(140 * MINUTE);
    expect(t.elapsed()).toBeLessThanOrEqual(152 * MINUTE);
  });

  it('counts growcodes calls for the job or the project, not for other jobs', async () => {
    const notes = new LeaseNotes(tempDir());
    const at20 = 1_000_000 + 20 * MINUTE;
    await notes.worked('L1', at20);
    await notes.worked('L9', at20 + 20 * MINUTE);
    const first = makeLoop({ notes, answer: get('same') });
    await first.loop.run();
    expect(first.elapsed()).toBe(50 * MINUTE);
    await notes.worked(P, at20 + 5 * MINUTE);
    const second = makeLoop({ notes, answer: get('same') });
    await second.loop.run();
    expect(second.elapsed()).toBe(55 * MINUTE);
  });

  /** Answers GET with one job and this time. */
  function get(time: string) {
    return (call: Call) =>
      call.method === 'GET'
        ? { leases: [{ leaseId: 'L1', lastHeartbeatAt: time }] }
        : undefined;
  }

  it('never ends while a job waits for the project owner', async () => {
    const t = makeLoop({
      answer: (call) =>
        call.at > 300 * MINUTE
          ? lost('L1', 'accepted')
          : { ok: ['L1'], lost: [], waitingForOwner: ['L1'] },
    });
    expect((await t.loop.run()).reason).toBe('ended');
  });

  it('keeps trying through a release of Grow, and that time is not idle time', async () => {
    let away = true;
    const t = makeLoop({
      answer: (call) => {
        away = call.at > 10 * MINUTE && call.at < 50 * MINUTE;
        if (away) return failure(call.at % 4000 ? undefined : 502);
        return get('same')(call);
      },
    });
    expect((await t.loop.run()).reason).toBe('no_work');
    // 30 minutes of quiet time and 40 minutes away.
    expect(t.elapsed()).toBeGreaterThanOrEqual(69 * MINUTE);
    expect(t.elapsed()).toBeLessThanOrEqual(72 * MINUTE);
    const pauses = t.calls
      .filter((c) => c.at > 12 * MINUTE && c.at < 48 * MINUTE)
      .map((c, i, all) => (i ? c.at - all[i - 1].at : 15_000));
    expect(Math.min(...pauses)).toBeGreaterThanOrEqual(14_000);
    expect(Math.max(...pauses)).toBeLessThanOrEqual(32_000);
  });

  it('waits as long as a 429 asks', async () => {
    const t = makeLoop({
      answer: (_, calls) =>
        calls.length === 1
          ? failure(429, 90_000, 'limit_check_unavailable')
          : lost('L1', 'accepted'),
    });
    await t.loop.run();
    expect(t.calls.map((c) => c.at)).toEqual([0, 90_000]);
  });

  it('ends with the error when Grow refuses it', async () => {
    const t = makeLoop({
      answer: () => new CliError('signed out', 'not_authenticated', 3),
    });
    await expect(t.loop.run()).rejects.toThrow('signed out');
    expect(t.calls).toHaveLength(1);
  });

  it('ends with the app that started it, and at once on Ctrl+C', async () => {
    let ticks = 0;
    const gone = makeLoop({ appGone: () => ++ticks > 3 });
    expect((await gone.loop.run()).reason).toBe('app_gone');
    expect(gone.elapsed()).toBeLessThan(10_000);

    const t = makeLoop({
      answer: () => {
        t.loop.stop();
        return failure();
      },
    });
    expect(await t.loop.run()).toMatchObject({
      reason: 'interrupted',
      held: ['L1'],
    });
  });

  it('leaves its jobs to a newer loop', async () => {
    const notes = new LeaseNotes(tempDir());
    const old = makeLoop({ notes, leaseIds: ['L1', 'L2'] });
    let looks = 0;
    const sleeping = makeLoop({
      notes,
      leaseIds: ['L1', 'L2'],
      appGone: () => {
        looks += 1;
        return false;
      },
      sleep: async (ms) => {
        sleeping.clock.now += ms;
        if (looks === 3) void old.loop.run();
        await new Promise((resolve) => setTimeout(resolve, 5));
      },
    });
    expect((await sleeping.loop.run()).reason).toBe('replaced');
    expect(sleeping.elapsed()).toBeLessThan(40_000);
    old.loop.stop();
  });

  it('forgives the time in which the computer slept', async () => {
    let slept = false;
    const t = makeLoop({
      answer: get('same'),
      sleep: async (ms) => {
        if (!slept && t.elapsed() > 5 * MINUTE) {
          slept = true;
          t.clock.now += 8 * 60 * MINUTE;
        }
        t.clock.now += ms;
      },
    });
    await t.loop.run();
    expect(t.elapsed()).toBeGreaterThanOrEqual(8 * 60 * MINUTE + 29 * MINUTE);
  });

  it('sends changed reports at once, only those, and again after a failure', async () => {
    const report = (leaseId: string, message: string) => ({
      leaseId,
      progress: { message },
    });
    const queue: Array<ReturnType<typeof report>[] | null> = [
      [report('L1', 'a'), report('L2', 'b')],
      null,
      null,
      [report('L1', 'a'), report('L2', 'c')],
    ];
    const progress: ProgressSource = {
      changed: async () => queue.shift() ?? null,
    };
    let failed = false;
    const t = makeLoop({
      leaseIds: ['L1', 'L2'],
      progress,
      answer: (call) => {
        if (call.at >= 3 * MINUTE)
          return {
            ok: [],
            lost: [
              { leaseId: 'L1', status: 'accepted' },
              { leaseId: 'L2', status: 'accepted' },
            ],
          };
        if (call.body.progress?.message === 'c' && !failed) {
          failed = true;
          return failure(503);
        }
        return undefined;
      },
    });
    await t.loop.run();
    const sent = t.calls.filter((c) => c.body.progress);
    expect(sent.map((c) => [c.path, c.body.progress.message, c.at])).toEqual([
      ['/L1/heartbeat', 'a', 0],
      ['/L2/heartbeat', 'b', 0],
      ['/L2/heartbeat', 'c', 6_000],
      ['/L2/heartbeat', 'c', 8_000],
    ]);
  });

  it('repeats a list of working sub-agents with its old time; that is no work', async () => {
    const queue = [
      [
        {
          leaseId: 'L1',
          progress: {
            message: 'm',
            agents: [{ id: '1', title: 't', state: 'working' as const }],
          },
        },
      ],
    ];
    const t = makeLoop({
      progress: { changed: async () => queue.shift() ?? null },
      answer: get('same'),
    });
    expect((await t.loop.run()).reason).toBe('no_work');
    const sent = t.calls.filter((c) => c.body?.progress);
    expect(sent.map((c) => c.at / MINUTE)).toEqual([0, 5, 10, 15, 20, 25, 30]);
    expect(sent[0].body.progress.updatedAt).toBeUndefined();
    expect(sent[5].body.progress.updatedAt).toBe(
      new Date(1_000_000).toISOString(),
    );
    expect(t.elapsed()).toBe(30 * MINUTE);
  });

  it('asks for the state of a job at once when its report is refused', async () => {
    const queue = [[{ leaseId: 'L1', progress: { message: 'late' } }]];
    const t = makeLoop({
      progress: {
        changed: async () =>
          t.elapsed() >= 10_000 ? (queue.shift() ?? null) : null,
      },
      answer: (call) =>
        call.body.progress
          ? failure(409, undefined, 'lease_not_claimable')
          : call.at
            ? lost('L1', 'accepted')
            : undefined,
    });
    expect((await t.loop.run()).reason).toBe('ended');
    expect(t.elapsed()).toBe(10_000);
  });
});

describe('progress reports', () => {
  const items = [{ key: 'audit-features', state: 'running' }];

  it('takes the shape of grow_heartbeat_node, for one job or a list', () => {
    const report = {
      message: 'Audit',
      unitKey: 'unit-03',
      items,
      done: 1,
      total: 7,
      unit: 'steps',
      stage: 'review',
      agents: [{ id: 'a', title: 'Audit', state: 'working' }],
    };
    expect(parseProgress(JSON.stringify(report), ['L1'])).toEqual([
      { leaseId: 'L1', progress: report },
    ]);
    expect(
      parseProgress(
        JSON.stringify([
          { leaseId: 'L2', message: 'x', items },
          { leaseId: 'L1', message: 'y', unitKey: 'unit-01' },
          { leaseId: 'L1', message: 'z', unitKey: 'unit-02' },
        ]),
        ['L1', 'L2'],
      ).map((r) => r.leaseId),
    ).toEqual(['L2', 'L1', 'L1']);
    expect(parseProgress('{"items":[]}', ['L1'], 'Hi')[0].progress).toEqual({
      message: 'Hi',
      items: [],
    });
  });

  it.each([
    ['{', /not valid JSON/],
    ['{}', /message: /],
    ['{"message":"x","state":1}', /Unrecognized key: "state"/],
    [
      '{"message":"x","items":[{"key":"a","state":"finished"}]}',
      /items\[0\]\.state: .*"running"/,
    ],
    [
      '{"message":"x","items":[{"key":"a","state":"done"},{"key":"a","state":"done"}]}',
      /"a" twice/,
    ],
    ['{"message":"x","unitKey":"unit 3"}', /unitKey: only letters/],
    ['{"message":"x","leaseId":"L9"}', /"L9" is not one of the jobs/],
    ['{"message":"x","unitKey":"unit-03"}', /needs "leaseId"/],
    ['[{"message":"x"},{"message":"y"}]', /two reports for the same job/],
    ['["x"]', /\[0\] must be a JSON object/],
    [
      JSON.stringify({
        message: 'x',
        items: Array.from({ length: 20 }, (_, i) => ({
          key: `k${i}`,
          state: 'done',
          detail: 'ü'.repeat(160),
          needed: 'ü'.repeat(160),
        })),
        leaseId: 'L1',
      }),
      /larger than 8192 bytes/,
    ],
  ])('refuses %s', (text, message) => {
    expect(() => parseProgress(text, ['L1', 'L2'])).toThrow(message);
  });

  it('reads files as Windows PowerShell writes them', () => {
    const text = '{"message":"Grüße"}';
    const utf16 = Buffer.from(`\ufeff${text}\r\n`, 'utf16le');
    expect(decodeText(utf16).trim()).toBe(text);
    expect(decodeText(Buffer.from(utf16).swap16()).trim()).toBe(text);
    expect(decodeText(Buffer.from(`\ufeff${text}`))).toBe(text);
    expect(decodeText(Buffer.from(text))).toBe(text);
  });

  it('a watched file: only changes, a half written one waits, a mistake is told once', async () => {
    const file = path.join(tempDir(), 'progress.json');
    const warnings: string[] = [];
    const source = new ProgressFile(file, ['L1'], (line) =>
      warnings.push(line),
    );
    const message = async () =>
      (await source.changed(false))?.[0].progress.message ?? null;
    expect(await message()).toBeNull();
    fs.writeFileSync(file, '{"message":"one"}');
    expect(await message()).toBe('one');
    expect(await message()).toBeNull();
    expect(await source.changed(true)).toBeNull();
    fs.writeFileSync(file, '{"message":"tw');
    expect(await message()).toBeNull();
    fs.writeFileSync(file, '{"message":"two!"}');
    expect(await message()).toBe('two!');
    fs.writeFileSync(file, '{"message":"three" "x"}');
    for (let i = 0; i < 5; i += 1) expect(await message()).toBeNull();
    expect(await source.changed(true)).toBeNull();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/not valid JSON.*The life signals go on/s);
    fs.rmSync(file);
    expect(await message()).toBeNull();
  });
});

describe('the app above the shells', () => {
  it('knows shells of every system', () => {
    for (const name of [
      'bash',
      '-zsh',
      '/bin/sh',
      'cmd.exe',
      'PowerShell.exe',
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    ])
      expect(isShell(name), name).toBe(true);
    for (const name of ['node', 'claude', 'Antigravity.exe', 'language_server'])
      expect(isShell(name), name).toBe(false);
  });

  const windows = [
    '4 0 System',
    '900 4 Antigravity.exe',
    '950 900 language server.exe',
    '960 950 powershell.exe',
    '970 960 cmd.exe',
    '980 970 node.exe',
  ].join('\r\n');

  it('Windows: asks PowerShell once and skips the shells', async () => {
    const f = makeRuntime({
      platform: 'win32',
      run: () => ({ status: 0, stdout: windows, stderr: '' }),
    });
    f.rt.parentPid = 970;
    expect(await findApp(f.rt)).toBe(950);
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0].command).toBe('powershell.exe');
    // The shell ended before we could look: nothing to watch.
    f.rt.parentPid = 555;
    expect(await findApp(f.rt)).toBeNull();
  });

  it('macOS: reads ps, with spaces in a path', async () => {
    const f = makeRuntime({
      platform: 'darwin',
      run: () => ({
        status: 0,
        stdout:
          '    1     0 /sbin/launchd\n  500     1 /Applications/My App.app/Contents/MacOS/App\n  501   500 /bin/zsh\n',
        stderr: '',
      }),
    });
    f.rt.parentPid = 501;
    expect(await findApp(f.rt)).toBe(500);
    expect(parseProcessList(windows).get(950)).toEqual({
      ppid: 900,
      name: 'language server.exe',
    });
  });

  it('does not watch the system, an unknown parent or an endless chain', async () => {
    const shell = async (pid: number) => ({ ppid: pid, name: 'sh' });
    expect(await appAbove(1, shell)).toBeNull();
    expect(await appAbove(7, async () => null)).toBeNull();
    expect(await appAbove(7, shell)).toBeNull();
    expect(await findApp(makeRuntime().rt)).toBeNull();
  });

  it.runIf(process.platform === 'linux')('Linux: reads /proc', async () => {
    const f = makeRuntime();
    f.rt.parentPid = process.pid;
    expect(await findApp(f.rt)).toBe(process.pid);
  });
});

describe('workflow heartbeat', () => {
  const beat = route('POST', `${NODES}/L1/heartbeat`, () =>
    json({ leaseId: 'L1' }),
  );
  const beat2 = route('POST', `${NODES}/L2/heartbeat`, () =>
    json({ leaseId: 'L2' }),
  );
  const batch = (value: unknown) =>
    route('POST', `${NODES}/heartbeat-batch`, () => json(value));

  it('without options sends what it always sent', async () => {
    const r = await cli(['workflow', 'heartbeat', 'L1', '-p', P], {
      routes: [beat],
    });
    expect(r.code).toBe(0);
    expect(r.out).toBe('Heartbeat sent for L1.\n');
    expect(r.f.requests).toHaveLength(1);
    expect(r.f.requests[0].body).toBe('{}');
  });

  it('carries progress from --message, a file or stdin', async () => {
    const argv = ['workflow', 'heartbeat', 'L1', '-p', P];
    const text = await cli([...argv, '--message', 'Half done'], {
      routes: [beat],
    });
    expect(bodies(text.f, '/L1/heartbeat')).toEqual([
      { progress: { message: 'Half done' } },
    ]);
    const items = [{ key: 'security', state: 'done' }];
    const file = await cli(
      [...argv, '--progress-file', 'p.json'],
      { routes: [beat] },
      (f) =>
        fs.writeFileSync(
          path.join(f.home, 'p.json'),
          JSON.stringify({ message: 'x', unitKey: 'unit-01', items }),
        ),
    );
    expect(bodies(file.f, '/L1/heartbeat')).toEqual([
      { progress: { message: 'x', unitKey: 'unit-01', items } },
    ]);
    const stdin = await cli([...argv, '--progress-file', '-'], {
      routes: [beat],
      stdin: '{"message":"y"}',
    });
    expect(bodies(stdin.f, '/L1/heartbeat')).toEqual([
      { progress: { message: 'y' } },
    ]);
  });

  it('sends nothing when the progress has a mistake', async () => {
    for (const extra of [
      ['--message', ''],
      ['--message', 'x'.repeat(241)],
      ['--progress-file', 'missing.json'],
      ['--interval', '60'],
      ['--loop', '--message', 'x'],
      ['--loop', '--interval', '5'],
      ['--loop', '--no-work-minutes', '1'],
      ['--loop', '--progress-file', '-'],
    ]) {
      const r = await cli(['workflow', 'heartbeat', 'L1', '-p', P, ...extra], {
        routes: [beat],
      });
      expect(r.code, extra.join(' ')).toBe(2);
      expect(r.f.requests).toHaveLength(0);
    }
  });

  it('takes several jobs in one call; each report goes to its own job', async () => {
    const r = await cli(
      ['workflow', 'heartbeat', 'L1', 'L2', 'L3', '-p', P].concat(
        '--progress-file',
        'p.json',
      ),
      {
        routes: [
          batch({
            ok: ['L1', 'L2'],
            lost: [{ leaseId: 'L3', status: 'expired' }],
          }),
          beat,
          beat2,
        ],
      },
      (f) =>
        fs.writeFileSync(
          path.join(f.home, 'p.json'),
          JSON.stringify([
            { leaseId: 'L2', message: 'two' },
            { leaseId: 'L3', message: 'three' },
          ]),
        ),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain('Heartbeat sent for 2 of 3 jobs.');
    expect(r.out).toContain('Job L3 has expired. Stop working on it');
    expect(bodies(r.f, '/heartbeat-batch')).toEqual([
      { leaseIds: ['L1', 'L2', 'L3'] },
    ]);
    expect(bodies(r.f, '/L2/heartbeat')).toEqual([
      { progress: { message: 'two' } },
    ]);
    expect(r.f.requests).toHaveLength(2);
  });

  it('--loop takes the interval of the claim, is silent and ends with one line', async () => {
    const claim = route('POST', `${NODES}/L1/claim`, () =>
      json({ lease: { leaseId: 'L1' }, heartbeatIntervalSeconds: 40 }),
    );
    const times: number[] = [];
    const config = tempDir();
    const routes = (f: { clock?: { now: number } }) => [
      claim,
      route(
        'POST',
        `${BASE}/harness/sessions/heartbeat`,
        () => new Response(null, { status: 204 }),
      ),
      route('POST', `${NODES}/heartbeat-batch`, () => {
        times.push(f.clock!.now);
        return json(
          times.length < 5
            ? { ok: ['L1'], lost: [] }
            : { ok: [], lost: [{ leaseId: 'L1', status: 'accepted' }] },
        );
      }),
    ];
    const env = { GROWCODES_CONFIG_DIR: config };
    const claimed = await cli(['workflow', 'claim', 'L1', '-p', P], {
      env,
      routes: routes({}),
    });
    expect(claimed.out).toContain('growcodes workflow heartbeat L1 --loop');
    const late: { clock?: { now: number } } = {};
    const r = await cli(
      ['workflow', 'heartbeat', 'L1', '--loop', '-p', P],
      { env, routes: routes(late) },
      (f) => (late.clock = f.clock),
    );
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    expect(r.out).toBe('Life signals ended: job L1 is done (accepted).\n');
    const gaps = times.slice(1).map((at, i) => at - times[i]);
    // Up to 10 % early, seen every 2 s.
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(36_000);
      expect(gap).toBeLessThanOrEqual(40_000);
    }
  });

  it('--loop reports a lost job and no work with exit code 1, also as JSON', async () => {
    const gone = await cli(
      ['workflow', 'heartbeat', 'L1', '--loop', '-p', P, '--json'],
      { routes: [batch(lost('L1', 'fell_back'))] },
    );
    expect(gone.code).toBe(1);
    expect(JSON.parse(gone.out)).toEqual({
      reason: 'ended',
      ended: [{ leaseId: 'L1', status: 'fell_back' }],
      held: [],
    });
    const quiet = await cli(
      ['workflow', 'heartbeat', 'L1', '--loop', '-p', P].concat(
        '--no-work-minutes',
        '5',
      ),
      {
        routes: [
          batch({ ok: ['L1'], lost: [] }),
          route('GET', NODES, () => json({ leases: [], nextCursor: null })),
        ],
      },
    );
    expect(quiet.code).toBe(1);
    expect(quiet.out).toMatch(/no sign of work on L1 for 5 minutes/);
    expect(quiet.out.trim().split('\n')).toHaveLength(1);
  });
});

describe('signs of work', () => {
  /** Names of the work notes after a command. */
  async function notesAfter(argv: string[]): Promise<string[]> {
    const { f } = await cli([...argv, '-p', P]);
    const dir = path.join(f.configDir, 'leases');
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  }

  it('are commands on a job or in the project, never life signals, waits or lists', async () => {
    expect(await notesAfter(['workflow', 'instructions', 'L1'])).toEqual([
      'L1.work',
    ]);
    expect(await notesAfter(['workflow', 'subtasks', 'list', 'L1'])).toEqual([
      'L1.work',
    ]);
    expect(await notesAfter(['workspace', 'get', 'a.txt'])).toEqual([
      `${P}.work`,
    ]);
    expect(
      await notesAfter([
        'memory',
        'create',
        '--content',
        'note',
        '--lease-id',
        'L1',
      ]),
    ).toEqual(['L1.work']);
    expect(await notesAfter(['memory', 'get', 'm1'])).toEqual([`${P}.work`]);
    expect(
      await notesAfter(['workflow', 'heartbeat', 'L1', '--message', 'x']),
    ).toEqual(['L1.work']);
    for (const argv of [
      ['memory', 'list'],
      ['workflow', 'heartbeat', 'L1'],
      ['workflow', 'nodes'],
      ['workflow', 'held'],
      ['workflow', 'release', 'L1'],
      ['status'],
    ])
      expect(await notesAfter(argv), argv.join(' ')).toEqual([]);
  });

  it('a config folder that cannot be written never fails a command', async () => {
    const notes = new LeaseNotes(path.join(tempDir(), 'x\0y'));
    await notes.worked('L1', 5);
    await notes.takeOver(['L1'], 'a', 5);
    expect(await notes.lastWork(['L1'])).toBe(0);
    expect(await notes.interval(['L1'])).toBeNull();
    expect(await notes.takenOver('L1', 'b')).toBe(false);
  });

  it('ignores ids that are no file name and removes old notes', async () => {
    const dir = tempDir();
    const notes = new LeaseNotes(dir);
    await notes.worked('../evil', 5);
    expect(fs.readdirSync(dir)).toEqual([]);
    await notes.saveInterval('L1', 60);
    expect(await notes.interval(['L1'])).toBe(60);
    expect(await notes.interval(['L1', 'L2'])).toBeNull();
    await notes.takeOver(['L2'], 'a', Date.now() + 9 * 24 * 60 * MINUTE);
    expect(fs.readdirSync(path.join(dir, 'leases'))).toEqual(['L2.loop']);
  });
});

describe('workflow held', () => {
  const holder = {
    userId: 'u1',
    credentialId: 'c1',
    harnessConnectionId: 'h1',
    clientKind: 'cli',
    clientName: 'growcodes',
  };
  const job = (leaseId: string, extra: object = {}) => ({
    leaseId,
    status: 'claimed',
    workflowName: 'Check',
    nodeLabel: 'Progress Dashboard',
    stepKey: 'check_features',
    parentLeaseId: null,
    holder,
    lastHeartbeatAt: '2026-12-07T11:58:00Z',
    expiresAt: '2026-12-07T15:00:00Z',
    ...extra,
  });
  const routes = [
    route('GET', `${BASE}/harness/whoami`, () =>
      json({ userId: 'u1', credentialId: 'c2', harnessConnectionId: 'h1' }),
    ),
    route('GET', `${BASE}/projects`, () =>
      json([
        { id: P, name: 'Docket' },
        { id: 'proj-2', name: 'Cairn' },
        { id: 'proj-3', name: 'Closed' },
      ]),
    ),
    route('GET', NODES, (req) =>
      req.url.searchParams.get('cursor')
        ? json({ leases: [job('L1')], nextCursor: null })
        : json({
            leases: [
              job('S1', { parentLeaseId: 'L1', nodeLabel: 'Audit' }),
              job('X1', { holder: { ...holder, harnessConnectionId: 'h2' } }),
            ],
            nextCursor: 'more',
          }),
    ),
    route('GET', `${BASE}/projects/proj-2/harness/nodes`, () =>
      json({ leases: [], nextCursor: null }),
    ),
    route('GET', `${BASE}/projects/proj-3/harness/nodes`, () =>
      json({ error: { code: 'forbidden', message: 'No access' } }, 403),
    ),
    route('GET', `${NODES}/L1/subtasks`, () =>
      json({
        subtasks: [{}],
        counts: { open: 3, accepted: 12, failed: 1, cancelled: 0 },
      }),
    ),
  ];

  it('lists the jobs of this connection in all projects and says how to go on', async () => {
    const r = await cli(['workflow', 'held'], { routes });
    expect(r.code).toBe(0);
    const lines = r.out.split('\n');
    expect(lines[1]).toMatch(
      /^L1 +Docket +check_features +Progress Dashboard +3 open, 12 done, 1 ended +2 min ago +3 h$/,
    );
    expect(lines[2]).toMatch(/^S1 .*sub-task: Audit/);
    expect(r.out).not.toContain('X1');
    expect(r.out).toContain(
      `growcodes workflow heartbeat L1 --project ${P}, then growcodes workflow instructions L1 --project ${P}`,
    );
    expect(r.err).toContain('Cannot read project Closed: No access');
    // Only reads: it takes over nothing.
    expect(r.f.requests.every((q) => q.method === 'GET')).toBe(true);
  });

  it('--project reads one project; nothing held is said plainly', async () => {
    const r = await cli(['workflow', 'held', '-p', 'proj-2'], { routes });
    expect(r.out).toMatch(/^This connection .* holds no job now\./);
    expect(
      r.f.requests.filter((q) => q.url.pathname.endsWith('/nodes')),
    ).toHaveLength(1);
    const bad = await cli(['workflow', 'held', '-p', 'proj-3'], { routes });
    expect(bad.code).toBe(1);
  });

  it('knows a holder like the Platform, and short time spans', () => {
    const lease = (h: object) =>
      ({ holder: { ...holder, ...h } }) as HarnessNodeLease;
    const me = { userId: 'u1', credentialId: 'c1', harnessConnectionId: null };
    expect(isHeldBy(lease({ harnessConnectionId: null }), me)).toBe(true);
    expect(isHeldBy(lease({}), me)).toBe(false);
    expect(
      isHeldBy(lease({ userId: 'u2' }), { ...me, harnessConnectionId: 'h1' }),
    ).toBe(false);
    expect(
      [-5, 30_000, 5 * MINUTE, 200 * MINUTE, 4000 * MINUTE].map(shortSpan),
    ).toEqual(['0 s', '30 s', '5 min', '3 h', '2 days']);
  });
});
