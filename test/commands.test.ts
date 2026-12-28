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

describe('help and usage', () => {
  it('prints general help and exits 2 without a command', async () => {
    const r = await cli([], { token: null });
    expect(r.code).toBe(2);
    expect(r.out).toContain('Usage: growcodes <command>');
    expect(r.out).toContain('stack-vm update-service-file');
  });

  it('--help exits 0; --version prints the version', async () => {
    expect((await cli(['--help'])).code).toBe(0);
    const v = await cli(['--version']);
    // Bare semver on one line: harnesses compare it as is.
    expect(v.out).toMatch(/^\d+\.\d+\.\d+\n$/);
    expect((await cli(['-v'])).out).toBe(v.out);
  });

  it('shows command and group help', async () => {
    const r = await cli(['stack', 'stop', '--help']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Usage: growcodes stack stop --yes');
    const g = await cli(['workflow']);
    expect(g.code).toBe(2);
    expect(g.out).toContain('growcodes workflow claim <leaseId>');
    const h = await cli(['help', 'stack-vm', 'exec']);
    expect(h.out).toContain('Usage: growcodes stack-vm exec');
  });

  it('rejects unknown commands, unknown flags and extra args', async () => {
    expect((await cli(['frobnicate'])).code).toBe(2);
    const flag = await cli(['projects', '--bogus']);
    expect(flag.code).toBe(2);
    expect(flag.err).toContain('Unknown option --bogus');
    expect((await cli(['projects', 'extra'])).err).toContain(
      'Unexpected argument "extra"',
    );
    expect((await cli(['projects', '--', 'x'])).code).toBe(2);
  });

  it('prints errors as JSON with --json', async () => {
    const r = await cli(['frobnicate', '--json']);
    expect(JSON.parse(r.err)).toEqual({
      error: {
        code: 'invalid_argument',
        message: expect.stringContaining('Unknown command'),
      },
    });
  });
});

describe('authentication', () => {
  it('fails with exit 3 when not logged in', async () => {
    const r = await cli(['projects'], { token: null });
    expect(r.code).toBe(3);
    expect(r.err).toContain('growcodes login');
  });

  it('login --token-stdin verifies, stores (0600 file) and never prints the token', async () => {
    const routes: Route[] = [
      route('GET', `${BASE}/harness/whoami`, (req) => {
        expect(req.headers.get('authorization')).toBe(`Bearer ${PERSONAL}`);
        return json({
          userId: 'u1',
          email: 'a@b.c',
          credentialKind: 'harness_personal',
        });
      }),
    ];
    const r = await cli(['login', '--token-stdin', '--json'], {
      token: null,
      stdin: `${PERSONAL}\n`,
      routes,
    });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({
      loggedIn: true,
      credentialKind: 'harness_personal',
      tokenStore: 'file',
    });
    noSecrets(r.out + r.err);
    const credFile = path.join(r.f.configDir, 'credentials.json');
    expect(fs.readFileSync(credFile, 'utf8')).not.toContain(PERSONAL);
    if (process.platform !== 'win32')
      expect(fs.statSync(credFile).mode & 0o777).toBe(0o600);
    const config = JSON.parse(
      fs.readFileSync(path.join(r.f.configDir, 'config.json'), 'utf8'),
    );
    expect(config.credentials[API]).toMatchObject({
      kind: 'harness_personal',
      backend: 'file',
    });
    expect(JSON.stringify(config)).not.toContain(PERSONAL);
  });

  it('login --token-stdin rejects bad tokens and refused tokens', async () => {
    expect(
      (
        await cli(['login', '--token-stdin'], {
          token: null,
          stdin: 'sk-not-grow',
        })
      ).code,
    ).toBe(2);
    expect(
      (await cli(['login', '--token-stdin'], { token: null, stdin: '' })).code,
    ).toBe(2);
    expect(
      (await cli(['login', '--token-stdin'], { token: null, stdinIsTTY: true }))
        .code,
    ).toBe(2);
    const refused = await cli(['login', '--token-stdin'], {
      token: null,
      stdin: PERSONAL,
      routes: [
        route('GET', `${BASE}/harness/whoami`, () =>
          json({ code: 'platform_api_revoked_key', message: 'Revoked' }, 401),
        ),
      ],
    });
    expect(refused.code).toBe(3);
    expect(
      fs.existsSync(path.join(refused.f.configDir, 'credentials.json')),
    ).toBe(false);
  });

  it('login refuses to run while GROWCODES_TOKEN is set', async () => {
    expect((await cli(['login'])).code).toBe(2);
  });

  it('device login stores rotated OAuth tokens, sends a heartbeat, and refreshes later', async () => {
    let tokenCalls = 0;
    const routes: Route[] = [
      route('POST', `${BASE}/oauth/device/code`, () =>
        json({
          device_code: 'dc',
          user_code: 'ABCD-1234',
          verification_uri: 'https://user.grow.codes/oauth/device',
          expires_in: 600,
          interval: 5,
        }),
      ),
      route('POST', `${BASE}/oauth/token`, (req) => {
        tokenCalls++;
        const form = new URLSearchParams(req.body ?? '');
        if (form.get('grant_type') === 'refresh_token') {
          expect(form.get('refresh_token')).toBe('grow_hrt_ONE');
          return json({
            access_token: 'grow_hat_TWO',
            refresh_token: 'grow_hrt_TWO',
            expires_in: 3600,
          });
        }
        return tokenCalls === 1
          ? json({ error: 'authorization_pending' }, 400)
          : json({
              access_token: 'grow_hat_ONE',
              refresh_token: 'grow_hrt_ONE',
              expires_in: 3600,
              scope: 'projects:read',
            });
      }),
      route('GET', `${BASE}/harness/whoami`, () =>
        json({ userId: 'u1', access: { allowed: true } }),
      ),
      route('POST', `${BASE}/harness/sessions/heartbeat`, (req) => {
        expect(JSON.parse(req.body ?? '{}')).toMatchObject({
          clientKind: 'cli',
          transport: 'cli',
          clientName: 'growcodes',
        });
        return new Response(null, { status: 204 });
      }),
      route('GET', `${BASE}/projects`, (req) =>
        json([{ id: 'p', name: req.headers.get('authorization') }]),
      ),
    ];
    const f = makeRuntime({
      routes,
      env: { GROWCODES_API_URL: API, GROWCODES_TOKEN_STORE: 'file' },
    });
    expect(await main(['login', '--no-browser'], f.rt)).toBe(0);
    expect(f.stderr()).toContain('ABCD-1234');
    expect(f.stdout()).toContain('Logged in to');
    noSecrets(f.stdout() + f.stderr());
    expect(
      f.requests.some((r) =>
        r.url.pathname.endsWith('/harness/sessions/heartbeat'),
      ),
    ).toBe(true);
    // Two hours later the access token has expired: the next command refreshes first.
    f.clock.now += 2 * 3600 * 1000;
    const before = f.stdout().length;
    expect(await main(['projects', '--json'], f.rt)).toBe(0);
    expect(JSON.parse(f.stdout().slice(before))[0].name).toBe(
      'Bearer [redacted]',
    );
    const last = f.requests[f.requests.length - 1];
    expect(last.headers.get('authorization')).toBe('Bearer grow_hat_TWO');
  });

  it('logout revokes OAuth tokens and clears the store', async () => {
    const routes: Route[] = [
      route('POST', `${BASE}/oauth/device/code`, () =>
        json({
          device_code: 'dc',
          user_code: 'U',
          verification_uri: 'https://u',
          interval: 1,
        }),
      ),
      route('POST', `${BASE}/oauth/token`, () =>
        json({
          access_token: 'grow_hat_X',
          refresh_token: 'grow_hrt_X',
          expires_in: 3600,
        }),
      ),
      route('GET', `${BASE}/harness/whoami`, () => json({})),
      route(
        'POST',
        `${BASE}/harness/sessions/heartbeat`,
        () => new Response(null, { status: 204 }),
      ),
      route('POST', `${BASE}/oauth/revoke`, () => json({})),
    ];
    const f = makeRuntime({
      routes,
      env: { GROWCODES_API_URL: API, GROWCODES_TOKEN_STORE: 'file' },
    });
    await main(['login', '--no-browser'], f.rt);
    expect(await main(['logout', '--json'], f.rt)).toBe(0);
    expect(
      f.requests.filter((r) => r.url.pathname.endsWith('/oauth/revoke')),
    ).toHaveLength(2);
    expect(await main(['projects'], f.rt)).toBe(3);
  });

  it('whoami exits 4 when harness access is blocked', async () => {
    const r = await cli(['whoami'], {
      routes: [
        route('GET', `${BASE}/harness/whoami`, () =>
          json({
            userId: 'u',
            access: { allowed: false, blockedReasons: ['terms_not_accepted'] },
          }),
        ),
        route(
          'POST',
          `${BASE}/harness/sessions/heartbeat`,
          () => new Response(null, { status: 204 }),
        ),
      ],
    });
    expect(r.code).toBe(4);
    expect(r.err).toContain('terms_not_accepted');
  });

  it('policy errors from any endpoint exit 4 with guidance', async () => {
    const r = await cli(['projects'], {
      routes: [
        route('GET', `${BASE}/projects`, () =>
          json(
            { error: { code: 'plan_required', message: 'Upgrade needed' } },
            403,
          ),
        ),
      ],
    });
    expect(r.code).toBe(4);
    expect(r.err).toContain('Billing');
  });
});

describe('project commands', () => {
  it('needs a project', async () => {
    const r = await cli(['status']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('growcodes use');
    expect((await cli(['status', '--project', '../x'])).code).toBe(2);
  });

  it('use validates and saves the default project; projects marks it', async () => {
    const routes = [
      route('GET', `${BASE}/projects/${P}`, () => json({ id: P })),
      route('GET', `${BASE}/projects`, () =>
        json([{ id: P, name: 'Shop', status: 'active' }]),
      ),
    ];
    const f = makeRuntime({
      routes,
      env: { GROWCODES_API_URL: API, GROWCODES_TOKEN: PERSONAL },
    });
    expect(await main(['use', P], f.rt)).toBe(0);
    expect(await main(['projects'], f.rt)).toBe(0);
    expect(f.stdout()).toMatch(/\*\s+proj-1\s+Shop/);
    expect(await main(['use', 'missing'], f.rt)).toBe(1);
    expect(await main(['use', '--clear'], f.rt)).toBe(0);
  });

  it('status, spec get (rendered), plan with paging', async () => {
    const routes = [
      route('GET', `${BASE}/projects/${P}/status`, () =>
        json({ journey: 'build' }),
      ),
      route(
        'POST',
        `${BASE}/harness/sessions/heartbeat`,
        () => new Response(null, { status: 204 }),
      ),
      route('GET', `${BASE}/projects/${P}/specification`, () =>
        json({
          projectId: P,
          name: 'Shop',
          summary: 'Sell things',
          domains: [
            {
              id: 'd1',
              title: 'Orders',
              description: 'Checkout',
              facts: ['Fast', { k: 1 }],
            },
          ],
        }),
      ),
      route('GET', `${BASE}/projects/${P}/plan/roles`, (req) =>
        json([
          {
            id: 'r1',
            name: 'Admin',
            page: req.url.searchParams.get('page'),
            limit: req.url.searchParams.get('limit'),
          },
        ]),
      ),
    ];
    expect(
      (await cli(['status', '-p', P, '--json'], { routes })).out,
    ).toContain('"journey": "build"');
    expect((await cli(['spec', 'get', '-p', P], { routes })).out).toBe(
      '# Shop\n\nSell things\n\n## Orders  [d1]\n\nCheckout\n- Fast\n- {"k":1}\n',
    );
    expect(
      (
        await cli(
          ['plan', 'roles', '-p', P, '--page', '2', '--limit', '10', '--json'],
          { routes },
        )
      ).out,
    ).toContain('"page": "2"');
    expect(
      (await cli(['plan', 'roles', '-p', P, '--page', '0'], { routes })).code,
    ).toBe(2);
    expect((await cli(['plan', 'bad/entity', '-p', P], { routes })).code).toBe(
      2,
    );
  });

  it('spec set sends { name?, summary?, domains } and validates fields', async () => {
    const bodies: unknown[] = [];
    const routes = [
      route('PATCH', `${BASE}/projects/${P}/specification`, (req) => {
        bodies.push(JSON.parse(req.body ?? ''));
        return json({ projectId: P, name: 'N', summary: null, domains: [] });
      }),
    ];
    const spec = {
      summary: 's',
      domains: [
        { id: 'd1', title: 'Orders', facts: ['a'] },
        { title: 'New domain', description: 'x' },
      ],
    };
    expect(
      (
        await cli(['spec', 'set', '-p', P, '--file', '-'], {
          routes,
          stdin: JSON.stringify(spec),
        })
      ).code,
    ).toBe(0);
    expect(
      (
        await cli(
          ['spec', 'set', '-p', P, '--name', 'Shop 2', '--summary', 'Better'],
          { routes },
        )
      ).out,
    ).toContain('# N');
    expect(bodies).toEqual([spec, { name: 'Shop 2', summary: 'Better' }]);
    expect(
      (
        await cli(['spec', 'set', '-p', P, '--file', '-'], {
          routes,
          stdin: '# markdown',
        })
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(['spec', 'set', '-p', P, '--file', '-'], {
          routes,
          stdin: '{"content":"x"}',
        })
      ).err,
    ).toContain('unknown field(s) content');
    expect(
      (
        await cli(['spec', 'set', '-p', P, '--file', '-'], {
          routes,
          stdin: '{"domains":[{"name":"x"}]}',
        })
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(['spec', 'set', '-p', P, '--file', '-'], {
          routes,
          stdin: '{"domains":[]}',
        })
      ).code,
    ).toBe(2);
    expect((await cli(['spec', 'set', '-p', P], { routes })).code).toBe(2);
    expect(bodies).toHaveLength(2);
  });

  it('features attach names a workspace file or a browser session, never image data', async () => {
    const seen: unknown[] = [];
    const routes = [
      route('POST', `${BASE}/projects/${P}/features/f1/images`, (req) => {
        seen.push(JSON.parse(req.body ?? ''));
        return json({ attachmentId: 'a1', fileName: 'login.png', size: 12 });
      }),
    ];
    const attach = (...flags: string[]) =>
      cli(['features', 'attach', 'f1', '-p', P, ...flags], { routes });

    const done = await attach(
      '--path',
      '.grow-workspace/tmp/login.png',
      '--service',
      'user-panel',
      '--description',
      'Login page',
    );
    expect(done.code).toBe(0);
    expect(done.out).toContain('Attached login.png (12 bytes) as a1.');
    expect((await attach('--browser-session', 'stack-browser-1')).code).toBe(0);
    expect(seen).toEqual([
      {
        path: '.grow-workspace/tmp/login.png',
        service: 'user-panel',
        description: 'Login page',
      },
      { browserSessionId: 'stack-browser-1' },
    ]);

    for (const wrong of [
      [],
      ['--path', 'a.png', '--browser-session', 's1'],
      ['--browser-session', 's1', '--service', 'web'],
      ['--path', '../a.png'],
      ['--path', 'a.png', '--service', 'web', '--sandbox-id', P],
    ])
      expect((await attach(...wrong)).code, wrong.join(' ')).toBe(2);
    expect(seen).toHaveLength(2);
  });

  it('features create/update follow the DTO (title, description, specs) and validate', async () => {
    const seen: Array<[string, unknown]> = [];
    const routes = [
      route('POST', `${BASE}/projects/${P}/features`, (req) => {
        seen.push(['create', JSON.parse(req.body ?? '')]);
        return json({ id: 'f1' });
      }),
      route('PATCH', `${BASE}/projects/${P}/features/f1`, (req) => {
        seen.push(['update', JSON.parse(req.body ?? '')]);
        return json({ id: 'f1' });
      }),
    ];
    const f = makeRuntime();
    const specs = path.join(f.home, 'specs.json');
    fs.writeFileSync(
      specs,
      JSON.stringify([
        { id: 's1', title: 'Pay', description: 'Card payments' },
      ]),
    );
    expect(
      (
        await cli(
          [
            'features',
            'create',
            '-p',
            P,
            '--title',
            'Cart',
            '--description',
            'Buy things fast',
            '--specs',
            specs,
            '--mvp',
            '--type',
            'feature',
          ],
          { routes },
        )
      ).code,
    ).toBe(0);
    expect(
      (
        await cli(['features', 'update', 'f1', '-p', P, '--file', '-'], {
          routes,
          stdin: '{"status":"done"}',
        })
      ).code,
    ).toBe(0);
    expect(
      (
        await cli(
          [
            'features',
            'update',
            'f1',
            '-p',
            P,
            '--no-mvp',
            '--parent-id',
            'p1',
          ],
          { routes },
        )
      ).code,
    ).toBe(0);
    expect(seen).toEqual([
      [
        'create',
        {
          title: 'Cart',
          description: 'Buy things fast',
          type: 'feature',
          isMvp: true,
          specs: [{ id: 's1', title: 'Pay', description: 'Card payments' }],
        },
      ],
      ['update', { status: 'done' }],
      ['update', { parentId: 'p1', isMvp: false }],
    ]);
    expect((await cli(['features', 'create', '-p', P], { routes })).code).toBe(
      2,
    );
    expect(
      (
        await cli(
          [
            'features',
            'create',
            '-p',
            P,
            '--title',
            'Ca',
            '--description',
            'long enough text',
          ],
          { routes },
        )
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(
          [
            'features',
            'create',
            '-p',
            P,
            '--title',
            'Cart',
            '--description',
            'short',
          ],
          { routes },
        )
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(['features', 'create', '-p', P, '--file', '-'], {
          routes,
          stdin: '[1]',
        })
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(['features', 'create', '-p', P, '--file', '-'], {
          routes,
          stdin: '{"name":"x"}',
        })
      ).err,
    ).toContain('unknown field(s) name');
    expect(
      (
        await cli(
          ['features', 'update', 'f1', '-p', P, '--status', 'shipped'],
          { routes },
        )
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(['features', 'update', 'f1', '-p', P, '--type', 'group'], {
          routes,
        })
      ).code,
    ).toBe(2);
    expect(
      (
        await cli(['features', 'update', 'f1', '-p', P, '--specs', '-'], {
          routes,
          stdin: '[{"id":"x"}]',
        })
      ).code,
    ).toBe(2);
    expect(
      (await cli(['features', 'update', 'f1', '-p', P], { routes })).code,
    ).toBe(2);
    expect(seen).toHaveLength(3);
  });

  it('logo set uploads base64 with the right type and limits', async () => {
    const f = makeRuntime();
    const logo = path.join(f.home, 'logo.png');
    fs.writeFileSync(logo, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    let body: Record<string, unknown> = {};
    const routes = [
      route('PUT', `${BASE}/projects/${P}/branding/logo`, (req) => {
        body = JSON.parse(req.body ?? '{}');
        return json({ ok: true });
      }),
    ];
    expect((await cli(['logo', 'set', logo, '-p', P], { routes })).code).toBe(
      0,
    );
    expect(body).toEqual({ mimeType: 'image/png', contentBase64: 'iVBORw==' });
    const gif = path.join(f.home, 'logo.gif');
    fs.writeFileSync(gif, 'x');
    expect((await cli(['logo', 'set', gif, '-p', P], { routes })).code).toBe(2);
    const big = path.join(f.home, 'big.webp');
    fs.writeFileSync(big, Buffer.alloc(2 * 1024 * 1024 + 1));
    expect((await cli(['logo', 'set', big, '-p', P], { routes })).code).toBe(2);
  });
});

describe('stack commands', () => {
  it('stop needs --yes and sends confirm:true; restart needs --yes locally and sends only stackId', async () => {
    const bodies: unknown[] = [];
    const routes = [
      route('POST', `${BASE}/projects/${P}/stack/stop`, (req) => {
        bodies.push(JSON.parse(req.body ?? ''));
        return json({ ok: true });
      }),
      route('POST', `${BASE}/projects/${P}/services/api/restart`, (req) => {
        bodies.push(JSON.parse(req.body ?? ''));
        return json({ ok: true });
      }),
    ];
    const refused = await cli(['stack', 'stop', '-p', P], { routes });
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('--yes');
    expect(
      (await cli(['services', 'restart', 'api', '-p', P], { routes })).code,
    ).toBe(2);
    expect(
      (await cli(['stack', 'stop', '-p', P, '--yes'], { routes })).code,
    ).toBe(0);
    expect(
      (await cli(['services', 'restart', 'api', '-p', P, '-y'], { routes }))
        .code,
    ).toBe(0);
    const stack = '0b6f0f3e-1d1c-4c3f-9a55-8c4a1c2b3d4e';
    expect(
      (
        await cli(
          ['services', 'restart', 'api', '-p', P, '-y', '--stack-id', stack],
          { routes },
        )
      ).code,
    ).toBe(0);
    expect(
      (
        await cli(['stack', 'stop', '-p', P, '--yes', '--stack-id', 'nope'], {
          routes,
        })
      ).code,
    ).toBe(2);
    expect(bodies).toEqual([{ confirm: true }, {}, { stackId: stack }]);
  });

  it('logs passes lines and prints text; validates input', async () => {
    const routes = [
      route('GET', `${BASE}/projects/${P}/services/api/logs`, (req) =>
        json({
          projectId: P,
          stackId: 's',
          serviceKey: 'api',
          status: 'running',
          pod: 'api-0',
          redacted: true,
          lines: [
            {
              timestamp: '2026-12-07T10:00:00Z',
              line: `n=${req.url.searchParams.get('lines')}`,
            },
            { timestamp: null, line: 'second' },
          ],
        }),
      ),
    ];
    expect(
      (await cli(['logs', 'api', '-n', '50', '-p', P], { routes })).out,
    ).toBe('2026-12-07T10:00:00Z  n=50\nsecond\n');
    expect((await cli(['logs', 'Api', '-p', P], { routes })).code).toBe(2);
    expect(
      (await cli(['logs', 'api', '--lines', '501', '-p', P], { routes })).code,
    ).toBe(2);
    expect((await cli(['logs', '../etc', '-p', P], { routes })).code).toBe(2);
  });

  it('stack start/status and services list', async () => {
    const routes = [
      route('POST', `${BASE}/projects/${P}/stack/start`, () => json(null, 202)),
      route('GET', `${BASE}/projects/${P}/stack`, () =>
        json({ state: 'running' }),
      ),
      route('GET', `${BASE}/projects/${P}/services`, () =>
        json({
          projectId: P,
          stackId: 's',
          managed: true,
          services: [
            {
              serviceKey: 'api',
              environmentId: null,
              status: 'running',
              isHealthy: true,
              readyReplicas: 1,
              restartCount: 0,
            },
          ],
        }),
      ),
    ];
    expect((await cli(['stack', 'start', '-p', P], { routes })).err).toBe('');
    expect((await cli(['stack', 'status', '-p', P], { routes })).out).toContain(
      'state: running',
    );
    expect((await cli(['services', '-p', P], { routes })).out).toMatch(
      /SERVICEKEY\s+STATUS\s+ISHEALTHY.*\napi\s+running\s+true\s+1\s+0/,
    );
  });
});
