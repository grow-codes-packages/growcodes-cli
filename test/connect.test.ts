import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  codexTomlBlock,
  connectAntigravity,
  connectClaude,
  connectCodex,
  proxyLaunch,
  type ConnectOptions,
} from '../src/connect/harnesses.js';
import {
  locatePack,
  readPackFile,
  skillDirs,
} from '../src/connect/skills-pack.js';
import { harnessPaths } from '../src/paths.js';
import { makeRuntime, tempDir } from './helpers.js';

const OPTS: ConnectOptions = {
  mode: 'proxy',
  dryRun: false,
  skills: true,
  claudeCode: true,
  force: false,
  apiUrl: 'https://api.grow.codes',
  mcpUrl: 'https://mcp.grow.codes/mcp',
};

/** Writes a small skills pack with a valid manifest. */
function makePack(overrides: Record<string, string> = {}): string {
  const root = tempDir('growcodes-pack-');
  const files: Record<string, string> = {
    'claude/skills/grow-safety/SKILL.md': '---\nname: grow-safety\n---\nSafety',
    'claude/skills/grow-work-next-step/SKILL.md':
      '---\nname: grow-work-next-step\n---\nLoop',
    'claude/skills/grow-work-next-step/ref/notes.md': 'notes',
    'codex/skills/grow-safety/SKILL.md': '---\nname: grow-safety\n---\nSafety',
    'codex/AGENTS.md':
      '<!-- grow-codes:begin v1.0.0 -->\n## Grow Codes\nUse skills.\n<!-- grow-codes:end -->\n',
    'codex/config.toml': '[mcp_servers.grow]\nurl = "x"\n',
    'antigravity/.agents/rules/grow-safety.md':
      '---\ntrigger: always_on\n---\n<!-- gen -->\n# Safety rules\nNever publish.',
    'antigravity/.agents/skills/grow-stack-ops/SKILL.md':
      '---\nname: grow-stack-ops\ndescription: stack\n---\n# Stack ops',
    'antigravity/.agents/skills/grow-work-next-step/SKILL.md':
      '---\nname: grow-work-next-step\ndescription: loop\n---\n# Loop',
    'antigravity/mcp_config.json': '{}',
  };
  const sha256: Record<string, string> = {};
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, overrides[rel] ?? content);
    sha256[rel] = crypto.createHash('sha256').update(content).digest('hex');
  }
  const list = (prefix: string) =>
    Object.keys(files).filter((f) => f.startsWith(prefix));
  fs.writeFileSync(
    path.join(root, 'manifest.json'),
    JSON.stringify({
      name: 'grow-codes',
      version: '1.0.0',
      mcpServerName: 'grow',
      mcpUrl: 'https://mcp.grow.codes/mcp',
      skills: [{ name: 'grow-safety' }],
      harnesses: {
        claude: { files: list('claude/') },
        codex: { files: list('codex/') },
        antigravity: { files: list('antigravity/') },
      },
      sha256,
    }),
  );
  return root;
}

describe('proxy launch', () => {
  it('uses absolute node + script by default and env only for non-default URLs', () => {
    const f = makeRuntime();
    expect(proxyLaunch(f.rt, OPTS)).toEqual({
      command: '/usr/bin/node',
      args: ['/opt/growcodes/bin/growcodes.js', 'mcp'],
    });
    expect(
      proxyLaunch(f.rt, {
        ...OPTS,
        command: 'growcodes',
        apiUrl: 'https://api.staging.grow.codes',
      }),
    ).toEqual({
      command: 'growcodes',
      args: ['mcp'],
      env: { GROWCODES_API_URL: 'https://api.staging.grow.codes' },
    });
  });

  it('writes a Codex TOML block with escaped Windows paths and env sub-table', () => {
    const f = makeRuntime({ platform: 'win32' });
    f.rt.execPath = 'C:\\Program Files\\nodejs\\node.exe';
    f.rt.scriptPath = 'C:\\npm\\growcodes.js';
    const block = codexTomlBlock(f.rt, {
      ...OPTS,
      mcpUrl: 'http://localhost:4000/mcp',
    });
    expect(block).toBe(
      '[mcp_servers.grow]\ncommand = "C:\\\\Program Files\\\\nodejs\\\\node.exe"\nargs = ["C:\\\\npm\\\\growcodes.js", "mcp"]\n\n[mcp_servers.grow.env]\nGROWCODES_MCP_URL = "http://localhost:4000/mcp"\n',
    );
    expect(codexTomlBlock(f.rt, { ...OPTS, mode: 'remote' })).toBe(
      '[mcp_servers.grow]\nurl = "https://mcp.grow.codes/mcp"\n',
    );
  });
});

describe('skills pack', () => {
  it('locates a bundled pack, then the monorepo pack, else null', async () => {
    const pkg = tempDir();
    expect(await locatePack(pkg)).toBeNull();
    const root = makePack();
    fs.renameSync(root, path.join(pkg, 'skills'));
    expect((await locatePack(pkg))?.root).toBe(path.join(pkg, 'skills'));
    await expect(locatePack(pkg, '/definitely/missing')).rejects.toThrow(
      /No skills pack/,
    );
  });

  it('verifies checksums and refuses unsafe paths', async () => {
    const pack = (await locatePack(
      '',
      makePack({ 'codex/AGENTS.md': 'tampered' }),
    ))!;
    await expect(readPackFile(pack, 'codex/AGENTS.md')).rejects.toMatchObject({
      code: 'skills_checksum_mismatch',
    });
    await expect(readPackFile(pack, '../etc/passwd')).rejects.toThrow(/Unsafe/);
    expect(
      (await readPackFile(pack, 'codex/config.toml')).toString(),
    ).toContain('mcp_servers');
  });

  it('groups skill directories', async () => {
    const pack = (await locatePack('', makePack()))!;
    const dirs = skillDirs(pack, 'claude', 'claude/skills/');
    expect(dirs.map((d) => d.name).sort()).toEqual([
      'grow-safety',
      'grow-work-next-step',
    ]);
    expect(
      dirs
        .find((d) => d.name === 'grow-work-next-step')!
        .files.map((f) => f.inner)
        .sort(),
    ).toEqual(['SKILL.md', 'ref/notes.md']);
  });

  it('validates the manifest shape', async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'manifest.json'), '{"name":"x"}');
    await expect(locatePack('', root)).rejects.toThrow(/not a skills pack/);
  });
});

describe('connect claude', () => {
  it('writes Claude Desktop config, runs claude mcp add-json, installs skills', async () => {
    const f = makeRuntime({
      platform: 'darwin',
      which: { claude: '/usr/local/bin/claude' },
      run: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    const paths = harnessPaths(f.rt);
    fs.mkdirSync(path.dirname(paths.claudeDesktopConfig), { recursive: true });
    fs.writeFileSync(
      paths.claudeDesktopConfig,
      JSON.stringify({
        mcpServers: { other: { command: 'x' } },
        theme: 'dark',
      }),
    );
    const pack = await locatePack('', makePack());
    const report = await connectClaude(f.rt, paths, OPTS, pack);
    const desktop = JSON.parse(
      fs.readFileSync(paths.claudeDesktopConfig, 'utf8'),
    );
    expect(desktop.theme).toBe('dark');
    expect(desktop.mcpServers.other).toEqual({ command: 'x' });
    expect(desktop.mcpServers.grow).toEqual({
      command: '/usr/bin/node',
      args: ['/opt/growcodes/bin/growcodes.js', 'mcp'],
    });
    expect(fs.existsSync(`${paths.claudeDesktopConfig}.growcodes.bak`)).toBe(
      true,
    );
    const add = f.runs.find((r) => r.args[1] === 'add-json')!;
    expect(add.args.slice(0, 5)).toEqual([
      'mcp',
      'add-json',
      '--scope',
      'user',
      'grow',
    ]);
    expect(JSON.parse(add.args[5])).toEqual({
      type: 'stdio',
      command: '/usr/bin/node',
      args: ['/opt/growcodes/bin/growcodes.js', 'mcp'],
    });
    expect(
      fs.readFileSync(
        path.join(
          paths.claudeSkillsDir,
          'grow-work-next-step',
          'ref',
          'notes.md',
        ),
        'utf8',
      ),
    ).toBe('notes');
    expect(report.packVersion).toBe('1.0.0');
    expect(report.actions.some((a) => a.action === 'run')).toBe(true);
  });

  it('skips Claude Desktop when absent and only hints Claude Code on Windows .cmd shims', async () => {
    const f = makeRuntime({ which: { claude: 'C:\\npm\\claude.cmd' } });
    const report = await connectClaude(
      f.rt,
      harnessPaths(f.rt),
      { ...OPTS, skills: false },
      null,
    );
    expect(report.actions[0]).toMatchObject({ action: 'skip' });
    expect(report.actions.find((a) => a.action === 'hint')!.detail).toContain(
      'claude mcp add-json --scope user grow',
    );
    expect(f.runs).toHaveLength(0);
  });

  it('writes ~/.claude.json itself when claude is only a Windows .cmd shim', async () => {
    const f = makeRuntime({ which: { claude: 'C:\\npm\\claude.cmd' } });
    const paths = harnessPaths(f.rt);
    fs.mkdirSync(paths.claudeHome, { recursive: true });
    fs.writeFileSync(
      paths.claudeCodeConfig,
      JSON.stringify({ numStartups: 3, mcpServers: { other: { url: 'x' } } }),
    );
    await connectClaude(
      f.rt,
      paths,
      { ...OPTS, mode: 'remote', skills: false },
      null,
    );
    const saved = JSON.parse(fs.readFileSync(paths.claudeCodeConfig, 'utf8'));
    expect(saved.numStartups).toBe(3);
    expect(saved.mcpServers.other).toEqual({ url: 'x' });
    expect(saved.mcpServers.grow).toEqual({
      type: 'http',
      url: 'https://mcp.grow.codes/mcp',
    });
    expect(f.runs).toHaveLength(0);
  });

  it('remote mode registers the HTTP URL with Claude Code and hints the Desktop connector', async () => {
    const f = makeRuntime({
      which: { claude: '/bin/claude' },
      run: () => ({ status: 0, stdout: '', stderr: '' }),
    });
    const report = await connectClaude(
      f.rt,
      harnessPaths(f.rt),
      { ...OPTS, mode: 'remote', skills: false },
      null,
    );
    const add = f.runs.find((r) => r.args[1] === 'add-json')!;
    expect(JSON.parse(add.args[5])).toEqual({
      type: 'http',
      url: 'https://mcp.grow.codes/mcp',
    });
    expect(report.actions[0].detail).toContain('Add custom connector');
  });

  it('dry run writes and runs nothing', async () => {
    const f = makeRuntime({ which: { claude: '/bin/claude' } });
    const paths = harnessPaths(f.rt);
    const report = await connectClaude(
      f.rt,
      paths,
      { ...OPTS, dryRun: true, force: true },
      await locatePack('', makePack()),
    );
    expect(f.runs).toHaveLength(0);
    expect(fs.existsSync(paths.claudeDesktopConfig)).toBe(false);
    expect(fs.existsSync(paths.claudeSkillsDir)).toBe(false);
    expect(report.actions.map((a) => a.action)).toEqual(
      expect.arrayContaining(['write', 'run', 'copy']),
    );
  });

  it('reports a failed claude registration as a hint', async () => {
    const f = makeRuntime({
      which: { claude: '/bin/claude' },
      run: () => ({ status: 1, stdout: '', stderr: 'boom' }),
    });
    const report = await connectClaude(
      f.rt,
      harnessPaths(f.rt),
      { ...OPTS, skills: false },
      null,
    );
    expect(
      report.actions.some((a) =>
        a.detail.startsWith('Claude Code registration failed'),
      ),
    ).toBe(true);
  });

  it('refuses to install a tampered pack', async () => {
    const f = makeRuntime();
    const pack = await locatePack(
      '',
      makePack({ 'claude/skills/grow-safety/SKILL.md': 'evil' }),
    );
    await expect(
      connectClaude(
        f.rt,
        harnessPaths(f.rt),
        { ...OPTS, claudeCode: false },
        pack,
      ),
    ).rejects.toMatchObject({ code: 'skills_checksum_mismatch' });
  });
});

describe('connect codex', () => {
  it('writes config.toml, skills and the AGENTS.md block idempotently', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    fs.mkdirSync(paths.codexHome, { recursive: true });
    fs.writeFileSync(
      paths.codexConfig,
      'model = "gpt-5"\n\n[mcp_servers.grow]\nurl = "old"\n',
    );
    fs.writeFileSync(paths.codexAgentsFile, '# Mine\n');
    const pack = await locatePack('', makePack());
    await connectCodex(f.rt, paths, OPTS, pack);
    await connectCodex(f.rt, paths, OPTS, pack);
    const toml = fs.readFileSync(paths.codexConfig, 'utf8');
    expect(toml).toBe(
      'model = "gpt-5"\n\n[mcp_servers.grow]\ncommand = "/usr/bin/node"\nargs = ["/opt/growcodes/bin/growcodes.js", "mcp"]\n',
    );
    const agents = fs.readFileSync(paths.codexAgentsFile, 'utf8');
    expect(agents.startsWith('# Mine')).toBe(true);
    expect(agents.match(/grow-codes:begin/g)).toHaveLength(1);
    expect(
      fs.existsSync(path.join(paths.codexSkillsDir, 'grow-safety', 'SKILL.md')),
    ).toBe(true);
  });

  it('remote mode writes the URL and tells the user to log in', async () => {
    const f = makeRuntime();
    const report = await connectCodex(
      f.rt,
      harnessPaths(f.rt),
      { ...OPTS, mode: 'remote', skills: false },
      null,
    );
    expect(fs.readFileSync(harnessPaths(f.rt).codexConfig, 'utf8')).toBe(
      '[mcp_servers.grow]\nurl = "https://mcp.grow.codes/mcp"\n',
    );
    expect(
      report.actions.some((a) => a.detail.includes('codex mcp login grow')),
    ).toBe(true);
  });

  it('honours --config-path and notes a missing pack', async () => {
    const f = makeRuntime();
    const custom = path.join(f.home, 'custom.toml');
    const report = await connectCodex(
      f.rt,
      harnessPaths(f.rt),
      { ...OPTS, configPath: custom },
      null,
    );
    expect(fs.existsSync(custom)).toBe(true);
    expect(report.actions.some((a) => a.action === 'skip')).toBe(true);
  });
});

describe('connect antigravity', () => {
  it('writes ~/.gemini/config: mcp_config.json, skills and the always-on rule without deleting user files', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    fs.mkdirSync(path.join(paths.antigravitySkillsDir, 'mine'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(paths.antigravitySkillsDir, 'mine', 'SKILL.md'),
      'keep',
    );
    const report = await connectAntigravity(
      f.rt,
      paths,
      OPTS,
      await locatePack('', makePack()),
    );
    expect(paths.antigravityMcpConfig).toBe(
      path.join(f.home, '.gemini', 'config', 'mcp_config.json'),
    );
    expect(
      JSON.parse(fs.readFileSync(paths.antigravityMcpConfig, 'utf8')).mcpServers
        .grow.command,
    ).toBe('/usr/bin/node');
    expect(
      fs.readFileSync(
        path.join(paths.antigravitySkillsDir, 'mine', 'SKILL.md'),
        'utf8',
      ),
    ).toBe('keep');
    for (const name of ['grow-stack-ops', 'grow-work-next-step']) {
      expect(
        fs.existsSync(path.join(paths.antigravitySkillsDir, name, 'SKILL.md')),
      ).toBe(true);
    }
    expect(
      fs.readFileSync(
        path.join(paths.antigravityRulesDir, 'grow-safety.md'),
        'utf8',
      ),
    ).toContain('trigger: always_on');
    expect(fs.existsSync(paths.antigravityLegacyRulesFile)).toBe(false);
    expect(fs.existsSync(paths.antigravityLegacyMcpConfig)).toBe(false);
    expect(report.actions.some((a) => a.action === 'hint')).toBe(false);
  });

  it('moves off the pre-2.0 layout: removes the old GEMINI.md block and points at leftovers', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    fs.mkdirSync(paths.antigravityLegacyWorkflowsDir, { recursive: true });
    fs.writeFileSync(
      path.join(paths.antigravityLegacyWorkflowsDir, 'grow-work-next-step.md'),
      'old',
    );
    fs.writeFileSync(
      paths.antigravityLegacyMcpConfig,
      JSON.stringify({ mcpServers: { grow: { command: 'old' } } }),
    );
    fs.writeFileSync(
      paths.antigravityLegacyRulesFile,
      'My global rule\n\n<!-- grow-codes:begin v1.4.2 -->\n# Safety rules\n<!-- grow-codes:end -->\n',
    );
    const report = await connectAntigravity(
      f.rt,
      paths,
      OPTS,
      await locatePack('', makePack()),
    );
    expect(fs.readFileSync(paths.antigravityLegacyRulesFile, 'utf8')).toBe(
      'My global rule\n',
    );
    const hints = report.actions.filter((a) => a.action === 'hint');
    expect(hints.map((a) => a.target)).toEqual([
      paths.antigravityLegacyMcpConfig,
      paths.antigravityLegacyWorkflowsDir,
    ]);
    expect(
      fs.readFileSync(
        path.join(
          paths.antigravityLegacyWorkflowsDir,
          'grow-work-next-step.md',
        ),
        'utf8',
      ),
    ).toBe('old');
  });

  it('remote mode uses serverUrl; --workspace installs skills and rules into .agents', async () => {
    const f = makeRuntime();
    await connectAntigravity(
      f.rt,
      harnessPaths(f.rt),
      { ...OPTS, mode: 'remote', workspace: 'proj' },
      await locatePack('', makePack()),
    );
    expect(
      JSON.parse(
        fs.readFileSync(harnessPaths(f.rt).antigravityMcpConfig, 'utf8'),
      ).mcpServers.grow,
    ).toEqual({ serverUrl: 'https://mcp.grow.codes/mcp' });
    expect(
      fs.existsSync(
        path.join(f.home, 'proj', '.agents', 'rules', 'grow-safety.md'),
      ),
    ).toBe(true);
    expect(
      fs.existsSync(
        path.join(
          f.home,
          'proj',
          '.agents',
          'skills',
          'grow-work-next-step',
          'SKILL.md',
        ),
      ),
    ).toBe(true);
  });

  it('fails clearly on an invalid existing config', async () => {
    const f = makeRuntime();
    const paths = harnessPaths(f.rt);
    fs.mkdirSync(path.dirname(paths.antigravityMcpConfig), { recursive: true });
    fs.writeFileSync(paths.antigravityMcpConfig, '{ broken');
    await expect(
      connectAntigravity(f.rt, paths, { ...OPTS, skills: false }, null),
    ).rejects.toThrow(/not valid JSON/);
  });
});
