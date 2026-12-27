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

describe('stack-vm and workspace', () => {
  it('exec quotes argv, uses the service target and passes the exit code through', async () => {
    let body: Record<string, unknown> = {};
    const routes = [
      route('POST', `${BASE}/projects/${P}/workspace/exec`, (req) => {
        body = JSON.parse(req.body ?? '{}');
        return json({
          exitCode: 3,
          stdout: 'out',
          stderr: 'err',
          truncated: false,
          durationMs: 5,
        });
      }),
    ];
    const r = await cli(
      [
        'stack-vm',
        'exec',
        'api',
        '-p',
        P,
        '--cwd',
        'app',
        '--',
        'grep',
        '-r',
        "it's here",
        '.',
      ],
      { routes },
    );
    expect(r.code).toBe(3);
    expect(r.out).toBe('out\n');
    expect(r.err).toBe('err\n');
    expect(body).toEqual({
      target: 'service:api',
      command: "grep -r 'it'\\''s here' .",
      timeoutSeconds: 120,
      cwd: 'app',
    });
    const single = await cli(
      ['workspace', 'exec', 'npm test', '-p', P, '--timeout', '600', '--json'],
      { routes },
    );
    expect(body).toMatchObject({
      target: 'sandbox',
      command: 'npm test',
      timeoutSeconds: 600,
    });
    expect(JSON.parse(single.out).exitCode).toBe(3);
    expect(
      (
        await cli(
          ['workspace', 'exec', '-p', P, '--timeout', '601', '--', 'ls'],
          { routes },
        )
      ).code,
    ).toBe(2);
    expect((await cli(['workspace', 'exec', '-p', P], { routes })).code).toBe(
      2,
    );
    expect(
      (await cli(['workspace', 'exec', 'ls', '-p', P, '--', 'ls'], { routes }))
        .code,
    ).toBe(2);
  });

  it('get prints content or saves decoded bytes', async () => {
    const routes = [
      route('GET', `${BASE}/projects/${P}/workspace/file`, (req) => {
        expect(req.url.searchParams.get('target')).toBe('service:web');
        return req.url.searchParams.get('path') === 'bin.dat'
          ? json({
              content: Buffer.from([0, 1, 2]).toString('base64'),
              encoding: 'base64',
            })
          : json({ content: 'hello', encoding: 'utf8' });
      }),
    ];
    expect(
      (await cli(['stack-vm', 'get', 'web', 'src/a.ts', '-p', P], { routes }))
        .out,
    ).toBe('hello');
    const r = await cli(
      ['stack-vm', 'get', 'web', 'bin.dat', '-p', P, '--out', 'x.dat'],
      { routes },
    );
    expect(fs.readFileSync(path.join(r.f.home, 'x.dat'))).toEqual(
      Buffer.from([0, 1, 2]),
    );
    expect(
      (
        await cli(['stack-vm', 'get', 'web', '../../etc/passwd', '-p', P], {
          routes,
        })
      ).code,
    ).toBe(2);
  });

  it('put sends utf8 or base64 and enforces limits', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const routes = [
      route('PUT', `${BASE}/projects/${P}/workspace/file`, (req) => {
        bodies.push(JSON.parse(req.body ?? '{}'));
        return json({ sha256: 'x' });
      }),
    ];
    await cli(['stack-vm', 'put', 'api', 'a.txt', '-p', P, '--file', '-'], {
      routes,
      stdin: 'text ✓',
    });
    await cli(
      [
        'workspace',
        'put',
        'b.bin',
        '-p',
        P,
        '--file',
        '-',
        '--expected-sha256',
        'A'.repeat(64),
      ],
      { routes, stdin: Buffer.from([0xff, 0x00]) },
    );
    expect(bodies[0]).toEqual({
      target: 'service:api',
      path: 'a.txt',
      content: 'text ✓',
      encoding: 'utf8',
    });
    expect(bodies[1]).toEqual({
      target: 'sandbox',
      path: 'b.bin',
      content: Buffer.from([0xff, 0]).toString('base64'),
      encoding: 'base64',
      expectedSha256: 'a'.repeat(64),
    });
    expect(
      (await cli(['workspace', 'put', 'b', '-p', P], { routes })).code,
    ).toBe(2);
    expect(
      (
        await cli(
          [
            'workspace',
            'put',
            'b',
            '-p',
            P,
            '--file',
            '-',
            '--expected-sha256',
            'zz',
          ],
          { routes, stdin: 'x' },
        )
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(['workspace', 'put', 'b', '-p', P, '--file', '-'], {
          routes,
          stdin: Buffer.alloc(2 * 1024 * 1024 + 1),
        })
      ).code,
    ).toBe(2);
  });

  it('update-service-file sends exact edits', async () => {
    const bodies: unknown[] = [];
    const routes = [
      route('PATCH', `${BASE}/projects/${P}/workspace/file`, (req) => {
        bodies.push(JSON.parse(req.body ?? '{}'));
        return json({ ok: true });
      }),
    ];
    expect(
      (
        await cli(
          [
            'stack-vm',
            'update-service-file',
            'api',
            'src/x.ts',
            '-p',
            P,
            '--old',
            'a',
            '--new',
            'b',
          ],
          { routes },
        )
      ).code,
    ).toBe(0);
    expect(
      (
        await cli(['workspace', 'patch', 'x.ts', '-p', P, '--edits', '-'], {
          routes,
          stdin: '{"edits":[{"oldText":"1","newText":"2"}]}',
        })
      ).code,
    ).toBe(0);
    expect(bodies).toEqual([
      {
        target: 'service:api',
        path: 'src/x.ts',
        edits: [{ oldText: 'a', newText: 'b' }],
      },
      {
        target: 'sandbox',
        path: 'x.ts',
        edits: [{ oldText: '1', newText: '2' }],
      },
    ]);
    expect(
      (
        await cli(
          [
            'stack-vm',
            'update-service-file',
            'api',
            'x',
            '-p',
            P,
            '--old',
            'a',
          ],
          { routes },
        )
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(['workspace', 'patch', 'x', '-p', P, '--edits', '-'], {
          routes,
          stdin: '[]',
        })
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(
          ['workspace', 'patch', 'x', '-p', P, '--edits', '-', '--old', 'a'],
          { routes, stdin: '[]' },
        )
      ).code,
    ).toBe(2);
  });

  it('rm needs --yes; tree/search/git/ensure call the right endpoints', async () => {
    const routes = [
      route('DELETE', `${BASE}/projects/${P}/workspace/file`, (req) =>
        json({ confirm: req.url.searchParams.get('confirm') }),
      ),
      route('GET', `${BASE}/projects/${P}/workspace/tree`, (req) =>
        json({
          depth: req.url.searchParams.get('depth'),
          path: req.url.searchParams.get('path'),
        }),
      ),
      route('POST', `${BASE}/projects/${P}/workspace/search`, (req) =>
        json(JSON.parse(req.body ?? '{}')),
      ),
      route('POST', `${BASE}/projects/${P}/workspace/git`, (req) =>
        json(JSON.parse(req.body ?? '{}')),
      ),
      route('POST', `${BASE}/projects/${P}/workspace/sandbox`, () =>
        json({ sandboxId: 's1' }),
      ),
    ];
    expect(
      (await cli(['workspace', 'rm', 'x', '-p', P], { routes })).code,
    ).toBe(2);
    expect(
      JSON.parse(
        (
          await cli(['workspace', 'rm', 'x', '-p', P, '--yes', '--json'], {
            routes,
          })
        ).out,
      ),
    ).toEqual({ confirm: 'true' });
    expect(
      JSON.parse(
        (
          await cli(
            ['stack-vm', 'tree', 'api', '-p', P, '--depth', '3', '--json'],
            { routes },
          )
        ).out,
      ),
    ).toEqual({ depth: '3', path: '.' });
    expect(
      (
        await cli(['stack-vm', 'tree', 'api', '-p', P, '--depth', '9'], {
          routes,
        })
      ).code,
    ).toBe(2);
    expect(
      JSON.parse(
        (
          await cli(
            [
              'workspace',
              'search',
              'TODO',
              '-p',
              P,
              '--glob',
              '*.ts',
              '--json',
            ],
            { routes },
          )
        ).out,
      ),
    ).toEqual({ target: 'sandbox', query: 'TODO', glob: '*.ts' });
    expect(
      JSON.parse(
        (
          await cli(
            [
              'workspace',
              'search',
              'a.*b',
              '-p',
              P,
              '--regex',
              '-i',
              '--max-results',
              '5',
              '--path',
              'src',
              '--json',
            ],
            { routes },
          )
        ).out,
      ),
    ).toEqual({
      target: 'sandbox',
      query: 'a.*b',
      path: 'src',
      regex: true,
      caseSensitive: false,
      maxResults: 5,
    });
    expect(
      (
        await cli(['workspace', 'search', 'x', '-p', P, '--glob', 'src/*.ts'], {
          routes,
        })
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(
          ['workspace', 'search', 'x', '-p', P, '--max-results', '501'],
          { routes },
        )
      ).code,
    ).toBe(2);
    expect(
      JSON.parse(
        (
          await cli(
            [
              'stack-vm',
              'git',
              'api',
              'commit',
              '-m',
              'msg',
              '-p',
              P,
              '--json',
            ],
            { routes },
          )
        ).out,
      ),
    ).toEqual({ target: 'service:api', op: 'commit', message: 'msg' });
    expect(
      (await cli(['stack-vm', 'git', 'api', 'commit', '-p', P], { routes }))
        .code,
    ).toBe(2);
    expect(
      (await cli(['stack-vm', 'git', 'api', 'rebase', '-p', P], { routes }))
        .code,
    ).toBe(2);
    expect(
      (await cli(['workspace', 'ensure', '-p', P], { routes })).out,
    ).toContain('sandboxId: s1');
  });

  it('sends sandboxId, createDirs, expectedSha256, recursive, mountStackWorkspaces and git cwd', async () => {
    const SB = '6f1c2b8e-0d4a-4b7e-9c1d-2e3f4a5b6c7d';
    const seen: Array<{
      method: string;
      path: string;
      query: Record<string, string>;
      body: unknown;
    }> = [];
    const record = (req: { method: string; url: URL; body: string | null }) => {
      seen.push({
        method: req.method,
        path: req.url.pathname.split('/workspace/')[1],
        query: Object.fromEntries(req.url.searchParams),
        body: req.body ? JSON.parse(req.body) : null,
      });
      return json({
        ok: true,
        exitCode: 0,
        stdout: '',
        stderr: '',
        truncated: false,
        durationMs: 1,
      });
    };
    const routes = [
      route('GET', /\/workspace\//, record),
      route('PUT', /\/workspace\//, record),
      route('PATCH', /\/workspace\//, record),
      route('DELETE', /\/workspace\//, record),
      route('POST', /\/workspace\//, record),
    ];
    await cli(['workspace', 'get', 'a.txt', '-p', P, '--sandbox-id', SB], {
      routes,
    });
    await cli(
      [
        'workspace',
        'put',
        'new/a.txt',
        '-p',
        P,
        '--file',
        '-',
        '--expected-sha256',
        'absent',
        '--no-create-dirs',
        '--sandbox-id',
        SB,
      ],
      { routes, stdin: 'x' },
    );
    await cli(
      [
        'workspace',
        'patch',
        'a.txt',
        '-p',
        P,
        '--old',
        'a',
        '--new',
        'b',
        '--expected-sha256',
        'b'.repeat(64),
      ],
      { routes },
    );
    await cli(['workspace', 'rm', 'dir', '-p', P, '--yes', '--recursive'], {
      routes,
    });
    await cli(
      [
        'workspace',
        'ensure',
        '-p',
        P,
        '--no-mount-stack-workspaces',
        '--sandbox-id',
        SB,
      ],
      { routes },
    );
    await cli(['stack-vm', 'git', 'api', 'status', '--cwd', 'app', '-p', P], {
      routes,
    });
    await cli(['workspace', 'tree', '-p', P, '--sandbox-id', SB], { routes });
    expect(seen).toEqual([
      {
        method: 'GET',
        path: 'file',
        query: { target: 'sandbox', sandboxId: SB, path: 'a.txt' },
        body: null,
      },
      {
        method: 'PUT',
        path: 'file',
        query: {},
        body: {
          target: 'sandbox',
          sandboxId: SB,
          path: 'new/a.txt',
          content: 'x',
          encoding: 'utf8',
          expectedSha256: 'absent',
          createDirs: false,
        },
      },
      {
        method: 'PATCH',
        path: 'file',
        query: {},
        body: {
          target: 'sandbox',
          path: 'a.txt',
          edits: [{ oldText: 'a', newText: 'b' }],
          expectedSha256: 'b'.repeat(64),
        },
      },
      {
        method: 'DELETE',
        path: 'file',
        query: {
          target: 'sandbox',
          path: 'dir',
          confirm: 'true',
          recursive: 'true',
        },
        body: null,
      },
      {
        method: 'POST',
        path: 'sandbox',
        query: {},
        body: { sandboxId: SB, mountStackWorkspaces: false },
      },
      {
        method: 'POST',
        path: 'git',
        query: {},
        body: { target: 'service:api', op: 'status', cwd: 'app' },
      },
      {
        method: 'GET',
        path: 'tree',
        query: { target: 'sandbox', sandboxId: SB, path: '.', depth: '2' },
        body: null,
      },
    ]);
    // Validation: --sandbox-id only on sandbox commands and must be a UUID; patch cannot use "absent".
    expect(
      (
        await cli(
          ['stack-vm', 'get', 'api', 'a', '-p', P, '--sandbox-id', SB],
          { routes },
        )
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(['workspace', 'get', 'a', '-p', P, '--sandbox-id', 'abc'], {
          routes,
        })
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(
          [
            'workspace',
            'patch',
            'a',
            '-p',
            P,
            '--old',
            'a',
            '--new',
            'b',
            '--expected-sha256',
            'absent',
          ],
          { routes },
        )
      ).code,
    ).toBe(2);
    expect(seen).toHaveLength(7);
  });

  it('exec reports a timeout with exit code 124', async () => {
    const routes = [
      route('POST', `${BASE}/projects/${P}/workspace/exec`, () =>
        json({
          exitCode: null,
          stdout: 'partial',
          stderr: '',
          truncated: false,
          timedOut: true,
          durationMs: 600000,
        }),
      ),
    ];
    const r = await cli(['workspace', 'exec', 'sleep 999', '-p', P], {
      routes,
    });
    expect(r.code).toBe(124);
    expect(r.err).toContain('timed out');
  });

  describe('--timing', () => {
    const timing = {
      totalMs: 540,
      queueMs: 10,
      transportMs: 130,
      commandMs: 400,
    };
    const LINE =
      '[total 540 ms = queue 10 ms + transport 130 ms + command 400 ms]\n';
    /** Routes of a server that reports times, or of an older one. */
    const served = (extra: object) => [
      route('POST', `${BASE}/projects/${P}/workspace/exec`, () =>
        json({
          exitCode: 0,
          stdout: 'out',
          stderr: '',
          truncated: false,
          durationMs: 400,
          ...extra,
        }),
      ),
      route('PUT', `${BASE}/projects/${P}/workspace/file`, () =>
        json({ path: 'a', sha256: 'x', bytes: 1, created: true, ...extra }),
      ),
    ];
    const exec = ['stack-vm', 'exec', 'api', 'ls', '-p', P];
    const put = ['workspace', 'put', 'a', '-p', P, '--file', '-'];

    it.each([
      ['exec', exec, 'out\n'],
      ['put', put, 'Wrote 1 bytes to a.\n'],
    ])(
      '%s shows the split on stderr only when asked',
      async (_n, argv, out) => {
        const options = { routes: served({ timing }), stdin: 'x' };
        const plain = await cli(argv, options);
        expect([plain.code, plain.out, plain.err]).toEqual([0, out, '']);
        const timed = await cli([...argv, '--timing'], options);
        expect([timed.code, timed.out, timed.err]).toEqual([0, out, LINE]);
        const asJson = await cli([...argv, '--timing', '--json'], options);
        expect(JSON.parse(asJson.out).timing).toEqual(timing);
        expect(asJson.err).toBe('');
      },
    );

    it.each([
      ['exec', exec],
      ['put', put],
    ])('%s works with a server that sends no times', async (_n, argv) => {
      const r = await cli([...argv, '--timing'], {
        routes: served({}),
        stdin: 'x',
      });
      expect(r.code).toBe(0);
      expect(r.err).toBe('[the server did not report times]\n');
    });
  });

  it.each([
    [['workspace', 'exec'], '280', 'the first 128 KB'],
    [['stack-vm', 'exec', 'api'], '600', 'the last 64 KB'],
  ])('%j names the limits of its target', async (command, seconds, output) => {
    const help = (await cli([...command, '--help'])).out;
    expect(help).toContain(`≤ ${seconds} s`);
    expect(help).toContain(`max ${seconds})`);
    expect(help).toContain(output);
    const r = await cli([...command, '-p', P, '--', 'ls'], {
      routes: [
        route('POST', `${BASE}/projects/${P}/workspace/exec`, () =>
          json({
            exitCode: 0,
            stdout: 'x',
            stderr: '',
            truncated: true,
            durationMs: 1,
          }),
        ),
      ],
    });
    expect(r.err).toContain(`only ${output}`);
  });

  it('maps path_outside_workspace to a remote error with the code', async () => {
    const routes = [
      route('GET', `${BASE}/projects/${P}/workspace/file`, () =>
        json(
          {
            error: {
              code: 'path_outside_workspace',
              message: 'Outside workspace',
            },
          },
          400,
        ),
      ),
    ];
    const r = await cli(
      ['workspace', 'get', '/etc/passwd', '-p', P, '--json'],
      { routes },
    );
    expect(r.code).toBe(1);
    expect(JSON.parse(r.err).error.code).toBe('path_outside_workspace');
  });
});
