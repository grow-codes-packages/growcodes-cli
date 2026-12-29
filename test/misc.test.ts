import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/commands/index.js';
import { compareVersions } from '../src/commands/update.js';
import { nodeVersionOk } from '../src/commands/doctor.js';
import {
  encodeContent,
  decodeContent,
  joinCommand,
  parseEdits,
  workspacePath,
} from '../src/commands/workspace.js';
import { pickNextLease, submitBody } from '../src/commands/workflow.js';
import { main } from '../src/main.js';
import { whichSync } from '../src/runtime.js';
import { VERSION } from '../src/version.js';
import { API, BASE, json, makeRuntime, route, tempDir } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));

describe('version', () => {
  it('matches package.json', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(here, '..', 'package.json'), 'utf8'),
    );
    expect(VERSION).toBe(pkg.version);
    expect(pkg.bin.growcodes).toBe('bin/growcodes.js');
    expect(pkg.engines.node).toBe('>=22');
  });

  it('compares versions', () => {
    expect(compareVersions('1.2.0', '1.10.0')).toBeLessThan(0);
    expect(compareVersions('v2.0.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0-rc.1')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBeLessThan(0);
  });

  it('node version gate', () => {
    expect(nodeVersionOk('22.0.0')).toBe(true);
    expect(nodeVersionOk('20.19.0')).toBe(false);
    expect(nodeVersionOk('18.19.1')).toBe(false);
  });
});

describe('command registry', () => {
  it('has unique paths, JSON-safe usage and every ticket command', () => {
    const keys = COMMANDS.map((c) => c.path.join(' '));
    expect(new Set(keys).size).toBe(keys.length);
    for (const required of [
      'login',
      'logout',
      'whoami',
      'projects',
      'status',
      'spec get',
      'spec set',
      'features',
      'features create',
      'features update',
      'features attach',
      'features context',
      'features memory',
      'features comments',
      'features comment',
      'features image',
      'plan',
      'logo set',
      'stack start',
      'stack stop',
      'stack status',
      'services',
      'logs',
      'stack-vm get',
      'stack-vm put',
      'stack-vm update-service-file',
      'stack-vm exec',
      'stack-vm tree',
      'workspace ensure',
      'workflow next',
      'workflow claim',
      'workflow instructions',
      'workflow heartbeat',
      'workflow held',
      'workflow submit',
      'workflow fail',
      'workflow release',
      'mcp',
      'connect claude',
      'connect codex',
      'connect antigravity',
      'doctor',
      'update',
    ]) {
      expect(keys).toContain(required);
    }
  });

  it('declares every CLI command the skills pack references', () => {
    const tools = path.join(here, '..', 'skills', 'src', 'tools.json');
    expect(fs.existsSync(tools)).toBe(true);
    const cli = JSON.parse(fs.readFileSync(tools, 'utf8')).cli as Record<
      string,
      string[]
    >;
    const keys = new Set(COMMANDS.map((c) => c.path.join(' ')));
    for (const [word, subs] of Object.entries(cli)) {
      for (const sub of subs.length ? subs : [''])
        expect(keys, `${word} ${sub}`).toContain(sub ? `${word} ${sub}` : word);
    }
  });
});

describe('workspace and workflow helpers', () => {
  it('encodes text as utf8 and binary as base64, and decodes both', () => {
    expect(encodeContent(Buffer.from('héllo'))).toEqual({
      content: 'héllo',
      encoding: 'utf8',
    });
    expect(encodeContent(Buffer.from([0xc3]))).toEqual({
      content: 'ww==',
      encoding: 'base64',
    });
    expect(decodeContent({ content: 'ww==', encoding: 'base64' })).toEqual(
      Buffer.from([0xc3]),
    );
    expect(decodeContent('raw')).toEqual(Buffer.from('raw'));
    expect(decodeContent({})).toEqual(Buffer.alloc(0));
  });

  it('quotes shell tokens', () => {
    expect(
      joinCommand(['npm', 'run', 'test:unit', '--', '--grep', 'a b', '$HOME']),
    ).toBe("npm run test:unit -- --grep 'a b' '$HOME'");
  });

  it('validates workspace paths and edits', () => {
    expect(workspacePath('src/a.ts')).toBe('src/a.ts');
    expect(() => workspacePath('a/../../b')).toThrow();
    expect(() => workspacePath('a\\..\\b')).toThrow();
    expect(() => workspacePath('a\0b')).toThrow();
    expect(() => parseEdits([{ oldText: '', newText: 'x' }])).toThrow(
      /Edit #1/,
    );
    expect(() => parseEdits({})).toThrow();
  });

  it('picks the oldest claimable lease and builds submit bodies', () => {
    const l = (leaseId: string, status: string, createdAt: string) =>
      ({ leaseId, status, createdAt }) as never;
    expect(
      pickNextLease([
        l('x', 'claimed', '2020'),
        l('b', 'claimable', '2026-02'),
        l('a', 'claimable', '2026-01'),
      ])?.leaseId,
    ).toBe('a');
    expect(pickNextLease([])).toBeNull();
    expect(submitBody('{"a":1}')).toEqual({ output: { a: 1 } });
    expect(submitBody('plain')).toEqual({ output: 'plain' });
  });
});

describe('whichSync', () => {
  it('finds programs on PATH', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'tool'), '');
    expect(whichSync('tool', { PATH: dir }, process.platform)).toBe(
      path.join(dir, 'tool'),
    );
    expect(whichSync('missing', { PATH: dir }, process.platform)).toBeNull();
  });
});

describe('update and doctor commands', () => {
  it('update reports a newer version from the registry', async () => {
    const f = makeRuntime({
      env: { GROWCODES_NPM_REGISTRY: 'https://registry.test' },
      routes: [
        route('GET', '/@grow-codes%2fcli', () =>
          json({ 'dist-tags': { latest: '99.0.0' } }),
        ),
      ],
    });
    expect(await main(['update', '--json'], f.rt)).toBe(0);
    expect(JSON.parse(f.stdout())).toMatchObject({
      current: VERSION,
      latest: '99.0.0',
      updateAvailable: true,
    });
    const down = makeRuntime({
      env: { GROWCODES_NPM_REGISTRY: 'https://registry.test' },
    });
    expect(await main(['update'], down.rt)).toBe(1);
  });

  it('doctor --json reports versions, URLs, reachability and apps; a missing login is only a warning', async () => {
    const f = makeRuntime({
      env: {
        GROWCODES_API_URL: API,
        GROWCODES_MCP_URL: 'https://mcp.test/mcp',
        GROWCODES_TOKEN_STORE: 'file',
      },
      routes: [
        route('GET', '/.well-known/oauth-authorization-server', () =>
          json({ issuer: API }),
        ),
        route('GET', '/.well-known/oauth-protected-resource', () =>
          json({ resource: 'https://mcp.test/mcp' }),
        ),
      ],
    });
    expect(await main(['doctor', '--json'], f.rt)).toBe(0);
    const report = JSON.parse(f.stdout());
    const byName = Object.fromEntries(
      report.checks.map((c: { check: string; status: string }) => [
        c.check,
        c.status,
      ]),
    );
    expect(byName).toMatchObject({
      node: 'ok',
      'config dir': 'ok',
      'token store': 'warn',
      login: 'warn',
      api: 'ok',
      mcp: 'ok',
      codex: 'warn',
    });
    expect(report).toMatchObject({
      ok: true,
      cliVersion: VERSION,
      nodeVersion: process.versions.node,
      config: {
        apiUrl: API,
        mcpUrl: 'https://mcp.test/mcp',
        apiUrlSource: 'env',
        mcpUrlSource: 'env',
      },
      reachability: {
        api: {
          url: `${API}/.well-known/oauth-authorization-server`,
          status: 200,
          ok: true,
        },
        mcp: {
          url: 'https://mcp.test/.well-known/oauth-protected-resource',
          status: 200,
          ok: true,
        },
      },
      loggedIn: false,
    });
    expect(report.apps.map((a: { client: string }) => a.client)).toEqual([
      'claude',
      'codex',
      'antigravity',
    ]);
    expect(report.apps.every((a: { detected: boolean }) => !a.detected)).toBe(
      true,
    );
  });

  it('doctor falls back to the RFC 9728 metadata path, warns without metadata and fails when unreachable', async () => {
    const suffixed = makeRuntime({
      env: {
        GROWCODES_API_URL: API,
        GROWCODES_MCP_URL: 'https://mcp.test/mcp',
      },
      routes: [
        route('GET', '/.well-known/oauth-authorization-server', () => json({})),
        route('GET', '/.well-known/oauth-protected-resource/mcp', () =>
          json({}),
        ),
      ],
    });
    await main(['doctor', '--json'], suffixed.rt);
    expect(JSON.parse(suffixed.stdout()).reachability.mcp).toMatchObject({
      url: 'https://mcp.test/.well-known/oauth-protected-resource/mcp',
      ok: true,
    });

    const bare = makeRuntime({
      env: {
        GROWCODES_API_URL: API,
        GROWCODES_MCP_URL: 'https://mcp.test/mcp',
      },
      routes: [
        route('GET', '/.well-known/oauth-authorization-server', () => json({})),
        route('GET', '/mcp', () => json({}, 401)),
      ],
    });
    await main(['doctor', '--json'], bare.rt);
    const warned = JSON.parse(bare.stdout());
    expect(warned.reachability.mcp).toMatchObject({ status: 404, ok: false });
    expect(
      warned.checks.find((c: { check: string }) => c.check === 'mcp').status,
    ).toBe('warn');

    const down = makeRuntime({
      env: {
        GROWCODES_API_URL: API,
        GROWCODES_MCP_URL: 'https://mcp.test/mcp',
      },
    });
    down.rt.fetch = (async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    }) as typeof fetch;
    expect(await main(['doctor', '--json'], down.rt)).toBe(1);
    const failed = JSON.parse(down.stdout());
    expect(failed.ok).toBe(false);
    expect(failed.reachability.api).toMatchObject({ status: null, ok: false });
    expect(failed.reachability.mcp).toMatchObject({ status: null, ok: false });
  });

  it('doctor reports the installed skills version per detected app', async () => {
    const f = makeRuntime({
      env: {
        GROWCODES_API_URL: API,
        GROWCODES_MCP_URL: 'https://mcp.test/mcp',
      },
      packageRoot: path.join(here, '..'),
      routes: [route('GET', /\/\.well-known\/oauth-/, () => json({}))],
    });
    const skill = (dir: string, version: string) => {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        `---\nname: grow-work-next-step\n---\n\n<!-- Grow Codes skills pack v${version}. Generated -->\n# Loop\n`,
      );
    };
    skill(
      path.join(f.home, '.codex', 'skills', 'grow-work-next-step'),
      '1.0.0',
    );
    skill(
      path.join(f.home, '.claude', 'skills', 'grow-work-next-step'),
      '99.0.0',
    );
    fs.mkdirSync(path.join(f.home, '.gemini', 'config'), {
      recursive: true,
    });
    await main(['doctor', '--json'], f.rt);
    const report = JSON.parse(f.stdout());
    const pack = JSON.parse(
      fs.readFileSync(path.join(here, '..', 'skills', 'manifest.json'), 'utf8'),
    ).version;
    expect(report.skillsPackVersion).toBe(pack);
    const apps = Object.fromEntries(
      report.apps.map((a: { client: string }) => [a.client, a]),
    );
    expect(apps.codex).toMatchObject({
      detected: true,
      skillsVersion: '1.0.0',
      skillsUpToDate: false,
    });
    expect(apps.claude).toMatchObject({
      detected: true,
      skillsVersion: '99.0.0',
      skillsUpToDate: true,
    });
    expect(apps.antigravity).toMatchObject({
      detected: true,
      skillsVersion: null,
      skillsUpToDate: null,
    });
    const checks = Object.fromEntries(
      report.checks.map((c: { check: string; status: string }) => [
        c.check,
        c.status,
      ]),
    );
    expect(checks).toMatchObject({
      'skills codex': 'warn',
      'skills claude': 'ok',
      'skills antigravity': 'warn',
    });
  });

  it('doctor passes when logged in and flags a stale harness command', async () => {
    const f = makeRuntime({
      env: {
        GROWCODES_API_URL: API,
        GROWCODES_MCP_URL: 'https://mcp.test/mcp',
        GROWCODES_TOKEN: 'grow_hpt_X',
      },
      routes: [
        route('GET', '/.well-known/oauth-authorization-server', () => json({})),
        route('GET', `${BASE}/harness/whoami`, () =>
          json({ access: { allowed: true } }),
        ),
        route('GET', '/.well-known/oauth-protected-resource', () => json({})),
      ],
    });
    fs.mkdirSync(path.join(f.home, '.codex'), { recursive: true });
    fs.writeFileSync(
      path.join(f.home, '.codex', 'config.toml'),
      '[mcp_servers.grow]\ncommand = "/nope/node"\nargs = ["x", "mcp"]\n',
    );
    expect(await main(['doctor', '--json'], f.rt)).toBe(1);
    const checks = JSON.parse(f.stdout()).checks as Array<{
      check: string;
      status: string;
    }>;
    expect(checks.find((c) => c.check === 'access')?.status).toBe('ok');
    expect(checks.find((c) => c.check === 'codex')?.status).toBe('fail');
  });
});
