import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMMANDS, main } from '../src/main.js';
import {
  API,
  BASE,
  json,
  makeRuntime,
  route,
  routeGuard,
  type FakeOptions,
  type Route,
} from './helpers.js';

// Advertising Platform API routes are registered in contract/platform-routes.json
// during post-swarm integration alongside GRO-4219.
routeGuard.enabled = false;

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const CAMPAIGN_ID = '22222222-2222-4222-8222-222222222222';
const APPROVAL_ID = '33333333-3333-4333-8333-333333333333';
const PERSONAL_TOKEN = 'grow_hpt_ADSSECRETTOKEN987654';
const ADS_BASE = `${BASE}/projects/${PROJECT_ID}/advertising`;

/** Runs `main()` against fake routes with default project and token env vars. */
async function cli(
  argv: string[],
  options: FakeOptions & {
    token?: string | null;
    project?: string | null;
  } = {},
) {
  const { token = PERSONAL_TOKEN, project = PROJECT_ID, ...rest } = options;
  const f = makeRuntime({
    ...rest,
    env: {
      GROWCODES_API_URL: API,
      GROWCODES_TOKEN_STORE: 'file',
      ...(token ? { GROWCODES_TOKEN: token } : {}),
      ...(project ? { GROWCODES_PROJECT: project } : {}),
      ...(rest.env ?? {}),
    },
  });
  const code = await main(argv, f.rt);
  return { code, f, out: f.stdout(), err: f.stderr() };
}

/** Asserts no Grow tokens, ad-platform secrets, or signed URLs leak into output. */
function assertNoLeaks(text: string): void {
  expect(text).not.toMatch(/grow_(hat|hrt|hpt|upk)_[A-Za-z0-9]{4,}/);
  expect(text).not.toContain('DEV_SECRET_KEY_123');
  expect(text).not.toContain('OAUTH_ACCESS_SECRET_456');
  expect(text).not.toContain('X-Amz-Signature=');
}

describe('ads command registration and help', () => {
  it('registers all 10 ads subcommands in COMMANDS and help output', async () => {
    const adsPaths = COMMANDS.filter((c) => c.path[0] === 'ads').map((c) =>
      c.path.join(' '),
    );
    expect(adsPaths).toEqual([
      'ads platforms',
      'ads overview',
      'ads metrics',
      'ads estimate',
      'ads campaigns',
      'ads draft',
      'ads creative',
      'ads launch',
      'ads attribution',
      'ads approval',
    ]);

    const general = await cli(['--help']);
    expect(general.code).toBe(0);
    expect(general.out).toContain('Advertising:');
    expect(general.out).toContain('ads platforms');
    expect(general.out).toContain('ads launch');

    const group = await cli(['ads']);
    expect(group.code).toBe(2);
    expect(group.out).toContain('Commands of growcodes ads:');
    expect(group.out).toContain('growcodes ads approval <approvalId>');

    const helpAds = await cli(['help', 'ads', 'launch']);
    expect(helpAds.code).toBe(0);
    expect(helpAds.out).toContain('Usage: growcodes ads launch <campaignId>');
  });

  it('requires authentication and project selection', async () => {
    const unauth = await cli(['ads', 'platforms'], { token: null });
    expect(unauth.code).toBe(3);

    const noProject = await cli(['ads', 'platforms'], { project: null });
    expect(noProject.code).toBe(2);
    expect(noProject.err).toContain('No project selected');
  });
});

describe('ads platforms, overview, metrics, and attribution', () => {
  it('lists platforms, supports --fields, redacts secrets, and strips VT escapes', async () => {
    const routes: Route[] = [
      route('GET', `${ADS_BASE}/platforms`, (req) => {
        expect(req.url.searchParams.get('fields')).toBe('platform,status');
        return json({
          platforms: [
            {
              platform: '\u001b[31mgoogle-ads\u001b[0m',
              accountId: '123-456-7890',
              currency: 'USD',
              status: 'connected',
              lastSyncAt: '2026-12-31T10:00:00Z',
              developerToken: 'DEV_SECRET_KEY_123',
              accessToken: 'OAUTH_ACCESS_SECRET_456',
            },
          ],
        });
      }),
    ];

    const jsonRes = await cli(
      ['ads', 'platforms', '--fields', 'platform,status', '--json'],
      { routes },
    );
    expect(jsonRes.code).toBe(0);
    assertNoLeaks(jsonRes.out + jsonRes.err);
    expect(JSON.parse(jsonRes.out)).toEqual({
      platforms: [
        {
          platform: '\u001b[31mgoogle-ads\u001b[0m',
          status: 'connected',
        },
      ],
    });

    const plainRes = await cli(['ads', 'platforms'], {
      routes: [
        route('GET', `${ADS_BASE}/platforms`, () =>
          json({
            platforms: [
              {
                platform: '\u001b[31mgoogle-ads\u001b[0m',
                accountId: '123-456-7890',
                currency: 'USD',
                status: 'connected',
                lastSyncAt: '2026-12-31T10:00:00Z',
                developerToken: 'DEV_SECRET_KEY_123',
              },
            ],
          }),
        ),
      ],
    });
    expect(plainRes.code).toBe(0);
    expect(plainRes.out).toContain('google-ads');
    expect(plainRes.out).not.toContain('\u001b[');
    assertNoLeaks(plainRes.out + plainRes.err);
  });

  it('fetches overview with date/platform query params and --fields projection', async () => {
    const routes: Route[] = [
      route('GET', `${ADS_BASE}/overview`, (req) => {
        expect(req.url.searchParams.get('dateFrom')).toBe('2026-12-01');
        expect(req.url.searchParams.get('dateTo')).toBe('2026-12-31');
        expect(req.url.searchParams.get('platforms')).toBe(
          'google-ads,meta-ads',
        );
        expect(req.url.searchParams.get('fields')).toBe('spendUsd,roas');
        return json({
          spendUsd: 1250.5,
          impressions: 42000,
          clicks: 980,
          roas: 3.4,
        });
      }),
    ];

    const res = await cli(
      [
        'ads',
        'overview',
        '--from',
        '2026-12-01',
        '--to',
        '2026-12-31',
        '--platforms',
        'google-ads, meta-ads',
        '--fields',
        'spendUsd,roas',
        '--json',
      ],
      { routes },
    );
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out)).toEqual({ spendUsd: 1250.5, roas: 3.4 });

    const badDate = await cli(['ads', 'overview', '--from', '12/01/2026']);
    expect(badDate.code).toBe(2);
    expect(badDate.err).toContain('YYYY-MM-DD');
  });

  it('queries granular metrics via POST /metrics/query and validates dimension/limit', async () => {
    const routes: Route[] = [
      route('POST', `${ADS_BASE}/metrics/query`, (req) => {
        expect(JSON.parse(req.body ?? '{}')).toEqual({
          dimensions: ['search_term'],
          dateFrom: '2026-12-01',
          dateTo: '2026-12-30',
          filters: { platform: 'google-ads' },
          limit: 25,
          fields: ['search_term', 'clicks', 'spendUsd'],
        });
        return json({
          rows: [
            {
              search_term: 'grow codes cli',
              impressions: 500,
              clicks: 42,
              spendUsd: 18.5,
            },
          ],
        });
      }),
    ];

    const res = await cli(
      [
        'ads',
        'metrics',
        '--dimension',
        'search_term',
        '--from',
        '2026-12-01',
        '--to',
        '2026-12-30',
        '--platform',
        'google-ads',
        '--limit',
        '25',
        '--fields',
        'search_term,clicks,spendUsd',
        '--json',
      ],
      { routes },
    );
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out)).toEqual({
      rows: [{ search_term: 'grow codes cli', clicks: 42, spendUsd: 18.5 }],
    });

    expect((await cli(['ads', 'metrics', '--dimension', 'bogus'])).code).toBe(
      2,
    );
    expect(
      (
        await cli([
          'ads',
          'metrics',
          '--dimension',
          'keyword',
          '--limit',
          '500',
        ])
      ).code,
    ).toBe(2);
  });

  it('fetches first-party attribution with model and --fields', async () => {
    const routes: Route[] = [
      route('GET', `${ADS_BASE}/attribution`, (req) => {
        expect(req.url.searchParams.get('model')).toBe('time_decay');
        expect(req.url.searchParams.get('platform')).toBe('meta-ads');
        return json({
          model: 'time_decay',
          conversions: 34,
          revenueUsd: 6800,
          channels: [
            { platform: 'meta-ads', conversions: 34, revenueUsd: 6800 },
          ],
        });
      }),
    ];

    const res = await cli(
      [
        'ads',
        'attribution',
        '--model',
        'time_decay',
        '--platform',
        'meta-ads',
        '--fields',
        'model,conversions,revenueUsd',
        '--json',
      ],
      { routes },
    );
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out)).toEqual({
      model: 'time_decay',
      conversions: 34,
      revenueUsd: 6800,
    });

    expect(
      (await cli(['ads', 'attribution', '--model', 'unsupported'])).code,
    ).toBe(2);
  });
});

describe('ads estimate, campaigns, draft, and creative', () => {
  it('runs cost estimation via POST /cost-estimates', async () => {
    const routes: Route[] = [
      route('POST', `${ADS_BASE}/cost-estimates`, (req) => {
        expect(JSON.parse(req.body ?? '{}')).toEqual({
          platforms: ['google-ads', 'meta-ads'],
          budgetUsd: 1500,
          geo: ['US', 'CA'],
          keywords: ['cloud ide', 'ai builder'],
          objective: 'leads',
        });
        return json(
          {
            estimateId: 'est-1',
            estimatedClicksMin: 600,
            estimatedClicksMax: 1100,
            cpcRangeUsd: [1.35, 2.5],
          },
          201,
        );
      }),
    ];

    const res = await cli(
      [
        'ads',
        'estimate',
        '--platforms',
        'google-ads,meta-ads',
        '--budget',
        '1500',
        '--geo',
        'US,CA',
        '--keywords',
        'cloud ide, ai builder',
        '--objective',
        'leads',
        '--json',
      ],
      { routes },
    );
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out)).toMatchObject({ estimateId: 'est-1' });

    expect(
      (
        await cli([
          'ads',
          'estimate',
          '--platforms',
          'google-ads',
          '--budget',
          '0',
          '--geo',
          'US',
        ])
      ).code,
    ).toBe(2);
  });

  it('lists campaigns and gets a single campaign by id', async () => {
    const routes: Route[] = [
      route('GET', `${ADS_BASE}/campaigns`, (req) => {
        expect(req.url.searchParams.get('status')).toBe('paused');
        expect(req.url.searchParams.get('platform')).toBe('google-ads');
        return json({
          campaigns: [
            {
              id: CAMPAIGN_ID,
              name: 'Q2 Search',
              platform: 'google-ads',
              status: 'paused',
              dailyBudgetUsd: 50,
            },
          ],
        });
      }),
      route('GET', `${ADS_BASE}/campaigns/${CAMPAIGN_ID}`, () =>
        json({
          id: CAMPAIGN_ID,
          name: 'Q2 Search',
          platform: 'google-ads',
          status: 'paused',
          dailyBudgetUsd: 50,
        }),
      ),
    ];

    const listRes = await cli(
      [
        'ads',
        'campaigns',
        '--status',
        'paused',
        '--platform',
        'google-ads',
        '--fields',
        'id,name,status',
        '--json',
      ],
      { routes },
    );
    expect(listRes.code).toBe(0);
    expect(JSON.parse(listRes.out)).toEqual({
      campaigns: [{ id: CAMPAIGN_ID, name: 'Q2 Search', status: 'paused' }],
    });

    const singleRes = await cli(['ads', 'campaigns', CAMPAIGN_ID], { routes });
    expect(singleRes.code).toBe(0);
    expect(singleRes.out).toContain('Q2 Search');
  });

  it('creates/updates PAUSED drafts, previews them, and blocks active/autoLaunch drafts', async () => {
    const routes: Route[] = [
      route('POST', `${ADS_BASE}/campaigns`, (req) => {
        const body = JSON.parse(req.body ?? '{}');
        expect(body).toMatchObject({
          name: 'Q2 Search',
          platform: 'google-ads',
          dailyBudgetUsd: 50,
          status: 'draft',
          initialState: 'PAUSED',
        });
        return json(
          { id: CAMPAIGN_ID, status: 'draft', remoteState: 'PAUSED' },
          201,
        );
      }),
      route('PATCH', `${ADS_BASE}/campaigns/${CAMPAIGN_ID}`, (req) => {
        expect(JSON.parse(req.body ?? '{}')).toEqual({
          name: 'Q2 Search Revised',
          dailyBudgetUsd: 60,
        });
        return json({
          id: CAMPAIGN_ID,
          name: 'Q2 Search Revised',
          status: 'draft',
        });
      }),
      route('POST', `${ADS_BASE}/campaigns/${CAMPAIGN_ID}/preview`, () =>
        json({
          campaignId: CAMPAIGN_ID,
          ready: true,
          warnings: [
            { code: 'low_budget', message: 'Consider raising budget' },
          ],
        }),
      ),
    ];

    const created = await cli(
      [
        'ads',
        'draft',
        'create',
        '--name',
        'Q2 Search',
        '--platform',
        'google-ads',
        '--daily-budget',
        '50',
        '--json',
      ],
      { routes },
    );
    expect(created.code).toBe(0);
    expect(JSON.parse(created.out)).toMatchObject({
      id: CAMPAIGN_ID,
      status: 'draft',
    });

    const updated = await cli(
      [
        'ads',
        'draft',
        'update',
        CAMPAIGN_ID,
        '--name',
        'Q2 Search Revised',
        '--daily-budget',
        '60',
        '--json',
      ],
      { routes },
    );
    expect(updated.code).toBe(0);
    expect(JSON.parse(updated.out)).toMatchObject({
      name: 'Q2 Search Revised',
    });

    const preview = await cli(
      ['ads', 'draft', 'preview', CAMPAIGN_ID, '--json'],
      { routes },
    );
    expect(preview.code).toBe(0);
    expect(JSON.parse(preview.out)).toMatchObject({ ready: true });

    // Spec file attempting status=active must fail closed before calling the API.
    const f = makeRuntime({
      env: {
        GROWCODES_API_URL: API,
        GROWCODES_TOKEN_STORE: 'file',
        GROWCODES_TOKEN: PERSONAL_TOKEN,
        GROWCODES_PROJECT: PROJECT_ID,
      },
      routes,
    });
    const specFile = path.join(f.home, 'bad-spec.json');
    fs.writeFileSync(
      specFile,
      JSON.stringify({
        name: 'Unsafe',
        platform: 'google-ads',
        status: 'active',
        autoLaunch: true,
      }),
    );
    const unsafeCode = await main(
      ['ads', 'draft', 'create', '--file', specFile],
      f.rt,
    );
    expect(unsafeCode).toBe(2);
    expect(f.requests).toHaveLength(0);
    expect(f.stderr()).toContain('PAUSED');
  });

  it('generates AI creative and strips signed storage URLs from output', async () => {
    const routes: Route[] = [
      route('POST', `${ADS_BASE}/creatives/generate`, (req) => {
        expect(JSON.parse(req.body ?? '{}')).toEqual({
          kind: 'image',
          prompt: 'Minimalist SaaS hero banner',
          aspectRatio: '16:9',
          campaignId: CAMPAIGN_ID,
          wait: true,
        });
        return json(
          {
            assetId: 'asset-99',
            kind: 'image',
            mimeType: 'image/png',
            width: 1920,
            height: 1080,
            storagePath: 'advertising/creatives/asset-99.png',
            status: 'completed',
            costEstimateUsd: 0.08,
            signedUrl:
              'https://r2.example.com/bucket/asset-99.png?X-Amz-Signature=deadbeef',
            download_url:
              'https://r2.example.com/bucket/asset-99.png?X-Amz-Signature=cafebabe',
            url: 'https://r2.example.com/bucket/asset-99.png?X-Amz-Signature=123456',
          },
          201,
        );
      }),
    ];

    const res = await cli(
      [
        'ads',
        'creative',
        'generate',
        '--kind',
        'image',
        '--prompt',
        'Minimalist SaaS hero banner',
        '--aspect-ratio',
        '16:9',
        '--campaign-id',
        CAMPAIGN_ID,
        '--wait',
        '--json',
      ],
      { routes },
    );
    expect(res.code).toBe(0);
    assertNoLeaks(res.out + res.err);
    const body = JSON.parse(res.out);
    expect(body).toEqual({
      assetId: 'asset-99',
      kind: 'image',
      mimeType: 'image/png',
      width: 1920,
      height: 1080,
      storagePath: 'advertising/creatives/asset-99.png',
      status: 'completed',
      costEstimateUsd: 0.08,
    });
    expect(body.signedUrl).toBeUndefined();
    expect(body.download_url).toBeUndefined();
    expect(body.url).toBeUndefined();
  });
});

describe('ads launch confirmation, approval polling, and 403 scope guidance', () => {
  it('refuses launch in non-TTY without --yes and makes zero API calls', async () => {
    const res = await cli([
      'ads',
      'launch',
      CAMPAIGN_ID,
      '--action',
      'launch',
      '--max-daily-budget',
      '50',
      '--rationale',
      'Ready for Q2 search launch after preview',
    ]);
    expect(res.code).toBe(2);
    expect(res.err).toContain('confirmation_required');
    expect(res.err).toContain('--yes');
    expect(res.f.requests).toHaveLength(0);
  });

  it('prompts interactively on TTY and cancels cleanly when user answers n', async () => {
    const res = await cli(
      [
        'ads',
        'launch',
        CAMPAIGN_ID,
        '--action',
        'launch',
        '--max-daily-budget',
        '50',
      ],
      { stdinIsTTY: true, stdin: 'n\n' },
    );
    expect(res.code).toBe(1);
    expect(res.out).toContain('Cancelled');
    expect(res.f.requests).toHaveLength(0);
  });

  it('submits owner-approval request on interactive y and with --yes', async () => {
    const routes: Route[] = [
      route('POST', `${ADS_BASE}/campaigns/${CAMPAIGN_ID}/launch`, (req) => {
        expect(JSON.parse(req.body ?? '{}')).toEqual({
          action: 'launch',
          confirm: true,
          maxDailyBudgetUsd: 50,
          rationale: 'Pre-flight passed; ready for owner review',
        });
        return json(
          {
            status: 'approval_required',
            approvalUrl: `/project/${PROJECT_ID}/integrations/approvals?highlight=${APPROVAL_ID}`,
            approval: {
              id: APPROVAL_ID,
              status: 'pending',
              operation: 'advertising.campaign.launch',
              expiresAt: '2026-12-31T13:30:00Z',
            },
          },
          202,
        );
      }),
    ];

    const ttyRes = await cli(
      [
        'ads',
        'launch',
        CAMPAIGN_ID,
        '--action',
        'launch',
        '--max-daily-budget',
        '50',
        '--rationale',
        'Pre-flight passed; ready for owner review',
      ],
      { stdinIsTTY: true, stdin: 'yes\n', routes },
    );
    expect(ttyRes.code).toBe(0);
    expect(ttyRes.out).toContain('status: approval_required');
    expect(ttyRes.out).toContain(`approvalId: ${APPROVAL_ID}`);
    expect(ttyRes.out).toContain('/integrations/approvals');

    const flagRes = await cli(
      [
        'ads',
        'launch',
        CAMPAIGN_ID,
        '--action',
        'launch',
        '--max-daily-budget',
        '50',
        '--rationale',
        'Pre-flight passed; ready for owner review',
        '--yes',
        '--json',
      ],
      { routes },
    );
    expect(flagRes.code).toBe(0);
    expect(JSON.parse(flagRes.out)).toMatchObject({
      status: 'approval_required',
      approval: { id: APPROVAL_ID, status: 'pending' },
    });
  });

  it('polls approval status with --wait until terminal state and fails on timeout', async () => {
    let calls = 0;
    const routes: Route[] = [
      route('GET', `${ADS_BASE}/approvals/${APPROVAL_ID}`, () => {
        calls++;
        const status =
          calls === 1 ? 'pending' : calls === 2 ? 'executing' : 'executed';
        return json({
          id: APPROVAL_ID,
          status,
          operation: 'advertising.campaign.launch',
        });
      }),
    ];

    const res = await cli(
      ['ads', 'approval', APPROVAL_ID, '--wait', '--timeout', '15', '--json'],
      { routes },
    );
    expect(res.code).toBe(0);
    expect(calls).toBe(3);
    expect(JSON.parse(res.out)).toMatchObject({
      id: APPROVAL_ID,
      status: 'executed',
    });

    const timedOut = await cli(
      ['ads', 'approval', APPROVAL_ID, '--wait', '--timeout', '3'],
      {
        routes: [
          route('GET', `${ADS_BASE}/approvals/${APPROVAL_ID}`, () =>
            json({ id: APPROVAL_ID, status: 'pending' }),
          ),
        ],
      },
    );
    expect(timedOut.code).toBe(1);
    expect(timedOut.err).toContain('approval_wait_timeout');
  });

  it('enhances 403 missing-scope responses with User Panel guidance and redacts tokens', async () => {
    const routes: Route[] = [
      route('GET', `${ADS_BASE}/platforms`, () =>
        json(
          {
            code: 'advertising_scope_required',
            message: `Missing scope advertising:read for token ${PERSONAL_TOKEN}`,
          },
          403,
        ),
      ),
    ];

    const res = await cli(['ads', 'platforms'], { routes });
    expect(res.code).toBe(1);
    expect(res.err).toContain('advertising:read');
    expect(res.err).toContain('User Panel');
    assertNoLeaks(res.out + res.err);
  });
});
