import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  parseClientChoice,
  parseSetupMode,
  selectClients,
} from '../src/commands/setup.js';
import type { AppStatus } from '../src/connect/apps.js';
import { packVersionOf } from '../src/connect/apps.js';
import { main } from '../src/main.js';
import { json, makeRuntime, route, type FakeOptions } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');
const packVersion = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'skills', 'manifest.json'), 'utf8'),
).version as string;

const DEV_API = 'https://api.dev.test';
const DEV_MCP = 'https://mcp.dev.test/mcp';
const URL_FLAGS = ['--api-url', DEV_API, '--mcp-url', DEV_MCP];

/** Fake runtime with the real skills pack and reachable dev endpoints. */
function setupRuntime(options: FakeOptions = {}) {
  return makeRuntime({
    packageRoot: repoRoot,
    routes: [route('GET', /^\/\.well-known\/oauth-/, () => json({ ok: true }))],
    ...options,
  });
}

/** App status stub. */
function app(client: AppStatus['client'], detected: boolean): AppStatus {
  return {
    client,
    detected,
    configDir: `/home/u/.${client}`,
    mcpConfigured: false,
    skillsVersion: null,
  };
}

describe('setup argument parsing', () => {
  it('parses --client and --mode', () => {
    expect(parseClientChoice(undefined)).toBe('auto');
    expect(parseClientChoice('Codex')).toBe('codex');
    expect(parseClientChoice('antigravity')).toBe('antigravity');
    expect(() => parseClientChoice('cursor')).toThrow(/--client must be/);
    expect(parseSetupMode(undefined)).toBe('remote');
    expect(parseSetupMode('proxy')).toBe('proxy');
    expect(() => parseSetupMode('stdio')).toThrow(/--mode must be/);
  });

  it('selects the requested app, or every detected app for auto', () => {
    const found = [
      app('claude', false),
      app('codex', true),
      app('antigravity', true),
    ];
    expect(selectClients('claude', found)).toEqual(['claude']);
    expect(selectClients('auto', found)).toEqual(['codex', 'antigravity']);
    expect(() =>
      selectClients('auto', [app('claude', false), app('codex', false)]),
    ).toThrow(/No supported AI app configuration found/);
  });

  it('reads the pack version of an installed skill or marked block', () => {
    expect(
      packVersionOf('---\n---\n<!-- Grow Codes skills pack v1.2.0. Gen -->'),
    ).toBe('1.2.0');
    expect(packVersionOf('<!-- grow-codes:begin v1.1.0 -->\nx')).toBe('1.1.0');
    expect(packVersionOf('# hand written')).toBeNull();
    expect(packVersionOf(null)).toBeNull();
  });

  it('rejects bad values with exit 2', async () => {
    const f = setupRuntime();
    expect(await main(['setup', '--client', 'cursor', '--json'], f.rt)).toBe(2);
    expect(JSON.parse(f.stderr()).error.code).toBe('invalid_argument');
    const g = setupRuntime();
    expect(
      await main(
        ['setup', '--client', 'codex', '--mcp-url', 'http://mcp.dev.test/mcp'],
        g.rt,
      ),
    ).toBe(2);
  });
});

describe('growcodes setup', () => {
  it('--dry-run --json prints the plan and writes nothing', async () => {
    const f = setupRuntime();
    const code = await main(
      ['setup', ...URL_FLAGS, '--client', 'codex', '--dry-run', '--json'],
      f.rt,
    );
    expect(code).toBe(0);
    const result = JSON.parse(f.stdout());
    expect(result).toMatchObject({
      status: 'planned',
      dryRun: true,
      applied: false,
      apiUrl: DEV_API,
      mcpUrl: DEV_MCP,
      mode: 'remote',
      client: 'codex',
      clients: ['codex'],
      doctor: null,
      config: {
        file: path.join(f.configDir, 'config.json'),
        changes: [
          { key: 'apiUrl', from: null, to: DEV_API },
          { key: 'mcpUrl', from: null, to: DEV_MCP },
        ],
      },
    });
    expect(result.connect).toHaveLength(1);
    expect(result.connect[0]).toMatchObject({
      harness: 'codex',
      dryRun: true,
      packVersion,
    });
    // The fake runtime is Linux, so on a Windows host paths mix separators.
    const slash = (p: string) => p.replace(/\\/g, '/');
    const targets = result.connect[0].actions.map(
      (a: { target?: string }) => a.target && slash(a.target),
    );
    expect(targets).toContain(
      slash(path.join(f.home, '.codex', 'config.toml')),
    );
    expect(targets).toContain(
      slash(path.join(f.home, '.codex', 'skills', 'grow-prepare-harness')),
    );
    expect(result.nextSteps.join(' ')).toMatch(/Restart Codex/);
    expect(fs.existsSync(path.join(f.configDir, 'config.json'))).toBe(false);
    expect(fs.existsSync(path.join(f.home, '.codex'))).toBe(false);
    expect(f.requests).toHaveLength(0);
  });

  it('without --yes and without a terminal prints the plan and exits 2', async () => {
    const f = setupRuntime();
    const code = await main(
      ['setup', ...URL_FLAGS, '--client', 'codex', '--json'],
      f.rt,
    );
    expect(code).toBe(2);
    expect(JSON.parse(f.stdout())).toMatchObject({
      status: 'confirmation_required',
      applied: false,
    });
    const error = JSON.parse(f.stderr()).error;
    expect(error.code).toBe('confirmation_required');
    expect(error.message).toMatch(/--yes/);
    expect(fs.existsSync(path.join(f.configDir, 'config.json'))).toBe(false);
    expect(fs.existsSync(path.join(f.home, '.codex'))).toBe(false);

    const text = setupRuntime();
    expect(
      await main(['setup', ...URL_FLAGS, '--client', 'codex'], text.rt),
    ).toBe(2);
    expect(text.stdout()).toMatch(/setup plan \(nothing changed yet\)/);
    expect(text.stdout()).toContain(`mcpUrl: (not set) -> ${DEV_MCP}`);
    expect(text.stderr()).toMatch(/run the same command with --yes/);
  });

  it('asks on a terminal: no changes nothing, yes applies', async () => {
    const no = setupRuntime({ stdinIsTTY: true, stdin: 'n\n' });
    expect(
      await main(['setup', ...URL_FLAGS, '--client', 'codex'], no.rt),
    ).toBe(1);
    expect(no.stderr()).toContain('Apply these changes? [y/N]');
    expect(no.stdout()).toMatch(/cancelled/);
    expect(fs.existsSync(path.join(no.home, '.codex'))).toBe(false);

    const yes = setupRuntime({ stdinIsTTY: true, stdin: 'y\n' });
    expect(
      await main(['setup', ...URL_FLAGS, '--client', 'codex'], yes.rt),
    ).toBe(0);
    expect(yes.stdout()).toMatch(/setup done/);
    expect(
      fs.readFileSync(path.join(yes.home, '.codex', 'config.toml'), 'utf8'),
    ).toContain(`url = "${DEV_MCP}"`);
  });

  it('--yes saves the URLs, connects the app, installs the skills and runs doctor', async () => {
    const f = setupRuntime();
    const code = await main(
      ['setup', ...URL_FLAGS, '--client', 'codex', '--yes', '--json'],
      f.rt,
    );
    expect(code).toBe(0);
    const result = JSON.parse(f.stdout());
    expect(result).toMatchObject({
      status: 'ready',
      applied: true,
      dryRun: false,
      doctor: {
        ok: true,
        config: { apiUrl: DEV_API, mcpUrl: DEV_MCP },
        reachability: { api: { ok: true }, mcp: { ok: true } },
      },
    });
    expect(result.nextSteps.join(' ')).toMatch(/growcodes login/);
    const codex = result.detected.find((a: AppStatus) => a.client === 'codex');
    expect(codex).toMatchObject({
      detected: true,
      mcpConfigured: true,
      skillsVersion: packVersion,
    });

    const config = JSON.parse(
      fs.readFileSync(path.join(f.configDir, 'config.json'), 'utf8'),
    );
    expect(config).toMatchObject({ apiUrl: DEV_API, mcpUrl: DEV_MCP });
    expect(
      fs.readFileSync(path.join(f.home, '.codex', 'config.toml'), 'utf8'),
    ).toBe(`[mcp_servers.grow]\nurl = "${DEV_MCP}"\n`);
    for (const name of ['grow-prepare-harness', 'grow-work-next-step'])
      expect(
        fs.existsSync(path.join(f.home, '.codex', 'skills', name, 'SKILL.md')),
      ).toBe(true);
    expect(
      fs.readFileSync(path.join(f.home, '.codex', 'AGENTS.md'), 'utf8'),
    ).toContain('grow_prepare_harness');

    // The saved URLs are used from now on, and a second run changes no URL.
    const again = setupRuntime();
    again.rt.env = f.rt.env;
    again.rt.homedir = f.home;
    expect(await main(['doctor', '--json'], again.rt)).toBe(0);
    const doctor = JSON.parse(again.stdout());
    expect(doctor.config).toMatchObject({
      apiUrl: DEV_API,
      apiUrlSource: 'config',
      mcpUrlSource: 'config',
    });
    const rerun = setupRuntime();
    rerun.rt.env = f.rt.env;
    rerun.rt.homedir = f.home;
    await main(['setup', '--client', 'codex', '--dry-run', '--json'], rerun.rt);
    expect(JSON.parse(rerun.stdout()).config.changes).toEqual([]);
  });

  it('reports needs_attention and exits 1 when doctor fails', async () => {
    const f = setupRuntime();
    f.rt.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    expect(
      await main(
        ['setup', ...URL_FLAGS, '--client', 'codex', '--yes', '--json'],
        f.rt,
      ),
    ).toBe(1);
    expect(JSON.parse(f.stdout())).toMatchObject({
      status: 'needs_attention',
      applied: true,
      doctor: { ok: false },
    });
  });

  it('--client auto connects every app found by its config folder', async () => {
    const f = setupRuntime();
    fs.mkdirSync(path.join(f.home, '.codex'), { recursive: true });
    fs.mkdirSync(path.join(f.home, '.gemini', 'antigravity'), {
      recursive: true,
    });
    expect(
      await main(['setup', ...URL_FLAGS, '--dry-run', '--json'], f.rt),
    ).toBe(0);
    const result = JSON.parse(f.stdout());
    expect(result.client).toBe('auto');
    expect(result.clients).toEqual(['codex', 'antigravity']);
    expect(result.connect.map((r: { harness: string }) => r.harness)).toEqual([
      'codex',
      'antigravity',
    ]);

    const none = setupRuntime();
    expect(await main(['setup', '--dry-run', '--json'], none.rt)).toBe(2);
    expect(JSON.parse(none.stderr()).error.code).toBe('no_client_detected');
  });

  it('plans Windows paths on Windows', async () => {
    const f = setupRuntime({
      platform: 'win32',
      env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' },
    });
    f.rt.homedir = 'C:\\Users\\me';
    expect(
      await main(
        ['setup', ...URL_FLAGS, '--client', 'codex', '--dry-run', '--json'],
        f.rt,
      ),
    ).toBe(0);
    const result = JSON.parse(f.stdout());
    const targets = result.connect[0].actions.map(
      (a: { target?: string }) => a.target,
    );
    expect(targets).toContain('C:\\Users\\me\\.codex\\config.toml');
    expect(targets).toContain('C:\\Users\\me\\.codex\\AGENTS.md');
    expect(
      result.detected.find((a: AppStatus) => a.client === 'claude').configDir,
    ).toBe('C:\\Users\\me\\.claude');
  });

  it('proxy mode writes the stdio proxy with the environment URLs', async () => {
    const f = setupRuntime();
    await main(
      [
        'setup',
        ...URL_FLAGS,
        '--client',
        'codex',
        '--mode',
        'proxy',
        '--yes',
        '--json',
      ],
      f.rt,
    );
    const toml = fs.readFileSync(
      path.join(f.home, '.codex', 'config.toml'),
      'utf8',
    );
    expect(toml).toContain('args = ["/opt/growcodes/bin/growcodes.js", "mcp"]');
    expect(toml).toContain(`GROWCODES_API_URL = "${DEV_API}"`);
    expect(toml).toContain(`GROWCODES_MCP_URL = "${DEV_MCP}"`);
  });
});
