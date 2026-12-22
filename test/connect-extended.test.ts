import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inspectApps, SETUP_CLIENTS } from '../src/connect/apps.js';
import {
  connectCline,
  connectCopilot,
  connectKilo,
  connectOpenCode,
  connectPi,
  connectRoo,
  connectWindsurf,
  type ConnectOptions,
} from '../src/connect/harnesses.js';
import { locatePack } from '../src/connect/skills-pack.js';
import { main } from '../src/main.js';
import { harnessPaths } from '../src/paths.js';
import { json, makeRuntime, route } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');
const packVersion = JSON.parse(
  fs.readFileSync(path.join(repoRoot, 'skills', 'manifest.json'), 'utf8'),
).version as string;

const OPTS: ConnectOptions = {
  mode: 'proxy',
  dryRun: false,
  skills: true,
  claudeCode: true,
  force: false,
  apiUrl: 'https://api.grow.codes',
  mcpUrl: 'https://mcp.grow.codes/mcp',
};

describe('connect extended harnesses', () => {
  it('connectOpenCode writes opencode.json ($schema, proxy + remote) and preserves mcp.servers if present', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    const pack = await locatePack(repoRoot);

    const proxyReport = await connectOpenCode(
      f.rt,
      paths,
      { ...OPTS, apiUrl: 'https://api.staging.test' },
      pack,
    );
    expect(proxyReport.harness).toBe('opencode');
    const saved = JSON.parse(fs.readFileSync(paths.opencodeConfig, 'utf8'));
    expect(saved.$schema).toBe('https://opencode.ai/config.json');
    expect(saved.mcp.grow).toEqual({
      type: 'local',
      command: ['/usr/bin/node', '/opt/growcodes/bin/growcodes.js', 'mcp'],
      environment: { GROWCODES_API_URL: 'https://api.staging.test' },
      enabled: true,
    });
    expect(
      fs.existsSync(
        path.join(paths.opencodeSkillsDir, 'grow-work-next-step', 'SKILL.md'),
      ),
    ).toBe(true);

    // Existing mcp.servers object: upsert into mcp.servers.grow and preserve other fields.
    fs.writeFileSync(
      paths.opencodeConfig,
      JSON.stringify({
        theme: 'dark',
        mcp: { servers: { other: { type: 'remote', url: 'https://x' } } },
      }),
    );
    const remoteReport = await connectOpenCode(
      f.rt,
      paths,
      { ...OPTS, mode: 'remote', skills: false },
      pack,
    );
    const updated = JSON.parse(fs.readFileSync(paths.opencodeConfig, 'utf8'));
    expect(updated.$schema).toBe('https://opencode.ai/config.json');
    expect(updated.theme).toBe('dark');
    expect(updated.mcp.servers.other).toEqual({
      type: 'remote',
      url: 'https://x',
    });
    expect(updated.mcp.servers.grow).toEqual({
      type: 'remote',
      url: 'https://mcp.grow.codes/mcp',
      enabled: true,
    });
    expect(
      remoteReport.actions.some(
        (a) =>
          a.action === 'hint' && a.detail.includes('opencode mcp auth grow'),
      ),
    ).toBe(true);
  });

  it('connectCopilot writes ~/.copilot/mcp-config.json and conditionally VS Code mcp.json', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    const pack = await locatePack(repoRoot);

    // Without VS Code dir and without force: only Copilot CLI config is written.
    await connectCopilot(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    expect(
      JSON.parse(fs.readFileSync(paths.copilotMcpConfig, 'utf8')).mcpServers
        .grow,
    ).toEqual({
      type: 'http',
      url: 'https://mcp.grow.codes/mcp',
      tools: ['*'],
    });
    expect(fs.existsSync(paths.vscodeMcpConfig)).toBe(false);
    expect(
      fs.existsSync(
        path.join(paths.copilotSkillsDir, 'grow-safety', 'SKILL.md'),
      ),
    ).toBe(true);

    // With VS Code dir present: writes servers.grow into VS Code mcp.json too.
    fs.mkdirSync(paths.vscodeUserDir, { recursive: true });
    await connectCopilot(f.rt, paths, { ...OPTS, mode: 'proxy' }, pack);
    expect(
      JSON.parse(fs.readFileSync(paths.copilotMcpConfig, 'utf8')).mcpServers
        .grow,
    ).toEqual({
      type: 'local',
      command: '/usr/bin/node',
      args: ['/opt/growcodes/bin/growcodes.js', 'mcp'],
      tools: ['*'],
    });
    expect(
      JSON.parse(fs.readFileSync(paths.vscodeMcpConfig, 'utf8')).servers.grow,
    ).toEqual({
      type: 'stdio',
      command: '/usr/bin/node',
      args: ['/opt/growcodes/bin/growcodes.js', 'mcp'],
    });

    // With force (even without VS Code dir) in remote mode:
    const g = makeRuntime();
    const gPaths = harnessPaths(g.rt);
    await connectCopilot(
      g.rt,
      gPaths,
      { ...OPTS, mode: 'remote', force: true, skills: false },
      null,
    );
    expect(
      JSON.parse(fs.readFileSync(gPaths.vscodeMcpConfig, 'utf8')).servers.grow,
    ).toEqual({
      type: 'http',
      url: 'https://mcp.grow.codes/mcp',
    });
  });

  it('connectWindsurf writes serverUrl in remote mode and stdio launch in proxy mode', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    const pack = await locatePack(repoRoot);

    await connectWindsurf(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    expect(
      JSON.parse(fs.readFileSync(paths.windsurfMcpConfig, 'utf8')).mcpServers
        .grow,
    ).toEqual({ serverUrl: 'https://mcp.grow.codes/mcp' });
    expect(
      fs.existsSync(
        path.join(paths.windsurfSkillsDir, 'grow-work-next-step', 'SKILL.md'),
      ),
    ).toBe(true);

    await connectWindsurf(f.rt, paths, { ...OPTS, skills: false }, pack);
    expect(
      JSON.parse(fs.readFileSync(paths.windsurfMcpConfig, 'utf8')).mcpServers
        .grow,
    ).toEqual({
      command: '/usr/bin/node',
      args: ['/opt/growcodes/bin/growcodes.js', 'mcp'],
    });
  });

  it('connectPi writes mcp.json, installs skills and emits the pi-mcp-adapter hint', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    const pack = await locatePack(repoRoot);

    const report = await connectPi(
      f.rt,
      paths,
      { ...OPTS, mode: 'remote' },
      pack,
    );
    expect(report.harness).toBe('pi');
    expect(
      JSON.parse(fs.readFileSync(paths.piMcpConfig, 'utf8')).mcpServers.grow,
    ).toEqual({ url: 'https://mcp.grow.codes/mcp' });
    expect(
      report.actions.some(
        (a) =>
          a.action === 'hint' &&
          a.detail.includes('pi install npm:pi-mcp-adapter'),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(paths.piSkillsDir, 'grow-work-next-step', 'SKILL.md'),
      ),
    ).toBe(true);
  });

  it('connectKilo writes mcp.grow in kilo.json and installs skills', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    const pack = await locatePack(repoRoot);

    await connectKilo(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    expect(
      JSON.parse(fs.readFileSync(paths.kiloConfig, 'utf8')).mcp.grow,
    ).toEqual({
      type: 'remote',
      url: 'https://mcp.grow.codes/mcp',
      enabled: true,
    });
    expect(
      fs.existsSync(
        path.join(paths.kiloSkillsDir, 'grow-work-next-step', 'SKILL.md'),
      ),
    ).toBe(true);

    await connectKilo(
      f.rt,
      paths,
      { ...OPTS, mcpUrl: 'http://localhost:4000/mcp', skills: false },
      pack,
    );
    expect(
      JSON.parse(fs.readFileSync(paths.kiloConfig, 'utf8')).mcp.grow,
    ).toEqual({
      type: 'local',
      command: ['/usr/bin/node', '/opt/growcodes/bin/growcodes.js', 'mcp'],
      environment: { GROWCODES_MCP_URL: 'http://localhost:4000/mcp' },
      enabled: true,
    });
  });

  it('connectCline and connectRoo write streamableHttp in remote mode and stdio in proxy mode', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    const pack = await locatePack(repoRoot);

    await connectCline(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    expect(
      JSON.parse(fs.readFileSync(paths.clineMcpConfig, 'utf8')).mcpServers.grow,
    ).toEqual({
      type: 'streamableHttp',
      url: 'https://mcp.grow.codes/mcp',
    });
    expect(
      fs.existsSync(
        path.join(paths.clineSkillsDir, 'grow-work-next-step', 'SKILL.md'),
      ),
    ).toBe(true);

    await connectRoo(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    expect(
      JSON.parse(fs.readFileSync(paths.rooMcpConfig, 'utf8')).mcpServers.grow,
    ).toEqual({
      type: 'streamableHttp',
      url: 'https://mcp.grow.codes/mcp',
    });
    expect(
      fs.existsSync(
        path.join(paths.rooSkillsDir, 'grow-work-next-step', 'SKILL.md'),
      ),
    ).toBe(true);

    await connectCline(f.rt, paths, { ...OPTS, skills: false }, pack);
    await connectRoo(f.rt, paths, { ...OPTS, skills: false }, pack);
    expect(
      JSON.parse(fs.readFileSync(paths.clineMcpConfig, 'utf8')).mcpServers.grow,
    ).toEqual({
      command: '/usr/bin/node',
      args: ['/opt/growcodes/bin/growcodes.js', 'mcp'],
    });
    expect(
      JSON.parse(fs.readFileSync(paths.rooMcpConfig, 'utf8')).mcpServers.grow,
    ).toEqual({
      command: '/usr/bin/node',
      args: ['/opt/growcodes/bin/growcodes.js', 'mcp'],
    });
  });
});

describe('inspectApps, CLI connect, setup and doctor for extended harnesses', () => {
  it('inspectApps detects all 7 new harnesses, MCP entries and skills versions', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    const pack = await locatePack(repoRoot);

    await connectOpenCode(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    await connectCopilot(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    await connectWindsurf(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    await connectPi(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    await connectKilo(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    await connectCline(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);
    await connectRoo(f.rt, paths, { ...OPTS, mode: 'remote' }, pack);

    const apps = await inspectApps(f.rt, paths);
    expect(apps.map((a) => a.client)).toEqual([...SETUP_CLIENTS]);
    for (const client of [
      'opencode',
      'copilot',
      'windsurf',
      'pi',
      'kilo',
      'cline',
      'roo',
    ] as const) {
      const entry = apps.find((a) => a.client === client);
      expect(entry, client).toMatchObject({
        detected: true,
        mcpConfigured: true,
        skillsVersion: packVersion,
      });
    }
  });

  it('CLI registers connect subcommands and runs setup + doctor cleanly for new harnesses', async () => {
    const routes = [
      route('GET', /^\/\.well-known\/oauth-/, () => json({ ok: true })),
    ];

    for (const harness of [
      'opencode',
      'copilot',
      'windsurf',
      'pi',
      'kilo',
      'cline',
      'roo',
    ]) {
      const f = makeRuntime({ packageRoot: repoRoot, routes });
      const code = await main(
        ['connect', harness, '--mode', 'remote', '--dry-run', '--json'],
        f.rt,
      );
      expect(code, harness).toBe(0);
      expect(JSON.parse(f.stdout())).toMatchObject({
        harness,
        mode: 'remote',
        dryRun: true,
        packVersion,
      });
    }

    // End-to-end setup --yes for opencode + doctor checks.
    const f = makeRuntime({ packageRoot: repoRoot, routes });
    const code = await main(
      [
        'setup',
        '--api-url',
        'https://api.dev.test',
        '--mcp-url',
        'https://mcp.dev.test/mcp',
        '--client',
        'opencode',
        '--yes',
        '--json',
      ],
      f.rt,
    );
    expect(code).toBe(0);
    const result = JSON.parse(f.stdout());
    expect(result.status).toBe('ready');
    const checks = Object.fromEntries(
      result.doctor.checks.map((c: { check: string; status: string }) => [
        c.check,
        c.status,
      ]),
    );
    expect(checks.opencode).toBe('ok');
    expect(checks['skills opencode']).toBe('ok');
    // Undetected extended harnesses do not pollute doctor checks.
    expect(checks.kilo).toBeUndefined();
    expect(checks.windsurf).toBeUndefined();
  });

  it('doctor warns for detected-but-unconnected new harnesses and fails on missing proxy binary', async () => {
    const routes = [
      route('GET', /^\/\.well-known\/oauth-/, () => json({ ok: true })),
    ];
    const f = makeRuntime({
      packageRoot: repoRoot,
      routes,
      env: {
        GROWCODES_API_URL: 'https://api.dev.test',
        GROWCODES_MCP_URL: 'https://mcp.dev.test/mcp',
      },
    });
    const paths = harnessPaths(f.rt);
    fs.mkdirSync(paths.piHome, { recursive: true });
    fs.mkdirSync(paths.opencodeConfigDir, { recursive: true });
    fs.writeFileSync(
      paths.opencodeConfig,
      JSON.stringify({
        mcp: {
          grow: {
            type: 'local',
            command: ['/definitely/missing/node', 'cli.js', 'mcp'],
            enabled: true,
          },
        },
      }),
    );
    const code = await main(['doctor', '--json'], f.rt);
    expect(code).toBe(1);
    const checks = Object.fromEntries(
      JSON.parse(f.stdout()).checks.map(
        (c: { check: string; status: string }) => [c.check, c.status],
      ),
    );
    expect(checks.pi).toBe('warn');
    expect(checks.opencode).toBe('fail');
  });
});
