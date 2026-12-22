/**
 * Reasoning effort of the agents `growcodes listen` starts: the allow-list,
 * what the local agent supports, and the command lines and environments.
 * The scheduler and end-to-end cases are in `listen.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { buildAgentPlan, splitArgs } from '../src/listen/agents.js';
import {
  EFFORT_LEVELS,
  argsSetEffort,
  claudeEffortLevels,
  codexEffortLevels,
  codexModel,
  effortArgs,
  fitEffort,
  mapRequestedEffort,
} from '../src/listen/effort.js';

const common = {
  dir: '/w/L1',
  prompt: 'PROMPT',
  mcp: { command: '/usr/bin/node', args: ['/opt/g/growcodes.js', 'mcp'] },
  mcpConfigFile: '/w/L1/mcp.json',
  env: { GROW_LEASE_ID: 'L1' } as Record<string, string>,
};

/** Values that must never reach a command line or an environment. */
const HOSTILE: unknown[] = [
  'high & calc.exe',
  "high' -c sandbox_mode='danger-full-access",
  'high"; rm -rf ~',
  '$(id)',
  '--dangerously-skip-permissions',
  ' high',
  'HIGH',
  'extreme',
  '',
  'constructor',
  '__proto__',
  3,
  true,
  ['high'],
  { effort: 'high' },
];

describe('requested effort values', () => {
  it('maps known values and nothing else', () => {
    expect(
      ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(
        mapRequestedEffort,
      ),
    ).toEqual(['low', 'low', 'low', 'medium', 'high', 'xhigh', 'max', 'max']);
    for (const value of [...HOSTILE, null, undefined])
      expect(mapRequestedEffort(value)).toBeNull();
  });

  it('fits a level to the supported ones: the same, the next lower, else the lowest', () => {
    expect(fitEffort('max', EFFORT_LEVELS)).toBe('max');
    expect(fitEffort('max', ['low', 'medium', 'high', 'xhigh'])).toBe('xhigh');
    expect(fitEffort('xhigh', ['low', 'medium', 'high', 'max'])).toBe('high');
    expect(fitEffort('low', ['high', 'max'])).toBe('high');
    expect(fitEffort('high', [])).toBeNull();
  });
});

describe('effort on the agent command line', () => {
  it('codex gets one config override before the permission flags', () => {
    const plan = buildAgentPlan('codex', {
      ...common,
      requestedEffort: 'xhigh',
    });
    const at = plan.args.indexOf("model_reasoning_effort='xhigh'");
    expect(plan.args[at - 1]).toBe('-c');
    expect(at).toBeLessThan(plan.args.indexOf('workspace-write'));
    expect(plan.args.at(-1)).toBe('-');
    expect(plan).toMatchObject({ effort: 'xhigh', requestedEffort: 'xhigh' });
  });

  it('claude gets --effort before the permission flags', () => {
    const plan = buildAgentPlan('claude', {
      ...common,
      requestedEffort: 'ultra',
    });
    const at = plan.args.indexOf('--effort');
    expect(plan.args.slice(at - 1, at + 3)).toEqual([
      '--strict-mcp-config',
      '--effort',
      'max',
      '--allowedTools',
    ]);
    expect(plan).toMatchObject({ effort: 'max', requestedEffort: 'max' });
  });

  it('opencode, kilo, pi and copilot handle requested effort properly', () => {
    const opencode = buildAgentPlan('opencode', {
      ...common,
      requestedEffort: 'high',
    });
    expect(opencode.args).toEqual([
      'run',
      '--format',
      'json',
      '--variant',
      'high',
      '--auto',
      '--',
      'PROMPT',
    ]);
    expect(opencode.env).toMatchObject({
      GROW_LEASE_ID: 'L1',
      OPENCODE_DISABLE_AUTOUPDATE: '1',
    });
    expect(opencode).toMatchObject({
      effort: 'high',
      requestedEffort: 'high',
      stdin: '',
    });

    const kilo = buildAgentPlan('kilo', {
      ...common,
      requestedEffort: 'xhigh',
    });
    expect(kilo.args).toEqual([
      'run',
      '--format',
      'json',
      '--variant',
      'xhigh',
      '--auto',
      '--',
      'PROMPT',
    ]);
    expect(kilo).toMatchObject({
      effort: 'xhigh',
      requestedEffort: 'xhigh',
      stdin: '',
    });

    const pi = buildAgentPlan('pi', {
      ...common,
      requestedEffort: 'ultra',
    });
    expect(pi.args).toEqual([
      '--mode',
      'json',
      '--thinking',
      'max',
      '--',
      'PROMPT',
    ]);
    expect(pi).toMatchObject({
      effort: 'max',
      requestedEffort: 'max',
      stdin: '',
    });

    const copilot = buildAgentPlan('copilot', {
      ...common,
      env: { GROW_LEASE_ID: 'L1', GROW_REQUESTED_EFFORT: 'stale' },
      requestedEffort: 'minimal',
    });
    expect(copilot.args).toEqual([
      '-p',
      'PROMPT',
      '--additional-mcp-config',
      '/w/L1/mcp.json',
      '--allow-all-tools',
    ]);
    expect(copilot.env).toEqual({
      GROW_LEASE_ID: 'L1',
      GROW_REQUESTED_EFFORT: 'low',
    });
    expect(copilot).toMatchObject({
      effort: null,
      requestedEffort: 'low',
      stdin: '',
    });
    for (const value of [null, undefined, ...HOSTILE]) {
      const plan = buildAgentPlan('copilot', {
        ...common,
        env: { GROW_LEASE_ID: 'L1', GROW_REQUESTED_EFFORT: 'stale' },
        requestedEffort: value,
      });
      expect(plan.env).toEqual({ GROW_LEASE_ID: 'L1' });
      expect(plan).toMatchObject({ effort: null, requestedEffort: null });
    }
  });

  it('builds effortArgs and detects argsSetEffort for opencode, pi, kilo and copilot', () => {
    expect(effortArgs('opencode', 'high')).toEqual(['--variant', 'high']);
    expect(effortArgs('kilo', 'medium')).toEqual(['--variant', 'medium']);
    expect(effortArgs('pi', 'xhigh')).toEqual(['--thinking', 'xhigh']);
    expect(effortArgs('copilot', 'high')).toEqual([]);

    for (const agent of ['opencode', 'kilo'] as const) {
      expect(argsSetEffort(agent, ['--variant', 'low'])).toBe(true);
      expect(argsSetEffort(agent, ['--variant=high'])).toBe(true);
      expect(argsSetEffort(agent, ['--variant-other', 'low'])).toBe(false);
      expect(argsSetEffort(agent, ['--auto'])).toBe(false);
      expect(argsSetEffort(agent, undefined)).toBe(false);
      const override = buildAgentPlan(agent, {
        ...common,
        requestedEffort: 'high',
        agentArgs: ['--variant', 'low'],
      });
      expect(override.args.filter((a) => a === '--variant')).toHaveLength(1);
      expect(override).toMatchObject({ effort: null, requestedEffort: 'high' });
    }

    expect(argsSetEffort('pi', ['--thinking', 'low'])).toBe(true);
    expect(argsSetEffort('pi', ['--thinking=max'])).toBe(true);
    expect(argsSetEffort('pi', ['--thinking-budget', '100'])).toBe(false);
    expect(argsSetEffort('pi', ['--no-tools'])).toBe(false);
    expect(argsSetEffort('pi', undefined)).toBe(false);
    const piOverride = buildAgentPlan('pi', {
      ...common,
      requestedEffort: 'high',
      agentArgs: ['--thinking=low'],
    });
    expect(piOverride.args.filter((a) => a.startsWith('--thinking'))).toEqual([
      '--thinking=low',
    ]);
    expect(piOverride).toMatchObject({ effort: null, requestedEffort: 'high' });

    expect(argsSetEffort('copilot', ['--allow-all-tools'])).toBe(false);
    expect(argsSetEffort('copilot', ['--effort', 'low'])).toBe(false);
    expect(argsSetEffort('copilot', undefined)).toBe(false);
  });

  it.each(['codex', 'claude', 'opencode', 'pi', 'kilo'] as const)(
    '%s: no, unknown or hostile effort starts exactly the same process as before',
    (agent) => {
      const before = buildAgentPlan(agent, common);
      expect(before.args.join(' ')).not.toMatch(/effort|variant|thinking/);
      expect(before).toMatchObject({ effort: null, requestedEffort: null });
      for (const requestedEffort of [null, undefined, ...HOSTILE])
        expect(buildAgentPlan(agent, { ...common, requestedEffort })).toEqual(
          before,
        );
    },
  );

  it('lowers the level to what is supported, and passes none when nothing is', () => {
    const plan = buildAgentPlan('codex', {
      ...common,
      requestedEffort: 'max',
      effortLevels: ['low', 'medium', 'high', 'xhigh'],
    });
    expect(plan.args).toContain("model_reasoning_effort='xhigh'");
    expect(plan).toMatchObject({ effort: 'xhigh', requestedEffort: 'max' });
    const old = buildAgentPlan('claude', {
      ...common,
      env: { CLAUDE_CODE_EFFORT_LEVEL: 'low' },
      requestedEffort: 'high',
      effortLevels: [],
    });
    expect(old.args).not.toContain('--effort');
    expect(old.env).toEqual({ CLAUDE_CODE_EFFORT_LEVEL: 'low' });
    expect(old).toMatchObject({ effort: null, requestedEffort: 'high' });
  });

  it('--agent-args come after the effort; an effort in them leaves everything to the user', () => {
    const other = buildAgentPlan('codex', {
      ...common,
      requestedEffort: 'high',
      agentArgs: ['-s', 'read-only'],
    });
    expect(other.args.indexOf("model_reasoning_effort='high'")).toBeLessThan(
      other.args.indexOf('read-only'),
    );

    const codex = buildAgentPlan('codex', {
      ...common,
      requestedEffort: 'high',
      agentArgs: splitArgs(`-c "model_reasoning_effort='low'"`),
    });
    expect(codex.args.filter((a) => /effort/.test(a))).toEqual([
      "model_reasoning_effort='low'",
    ]);
    const env = { CLAUDE_CODE_EFFORT_LEVEL: 'medium' };
    const claude = buildAgentPlan('claude', {
      ...common,
      env,
      requestedEffort: 'high',
      agentArgs: ['--effort', 'low'],
    });
    expect(claude.args.filter((a) => a === '--effort')).toHaveLength(1);
    expect(claude.args.slice(-2)).toEqual(['--effort', 'low']);
    expect(claude.env).toEqual(env);
    expect(claude).toMatchObject({ effort: null, requestedEffort: 'high' });
  });

  it('recognises every way to set an effort in --agent-args', () => {
    for (const args of [
      ['-c', 'model_reasoning_effort=low'],
      ['-cmodel_reasoning_effort=low'],
      ['--config=model_reasoning_effort="low"'],
      ['--config', ' model_reasoning_effort = "low"'],
    ])
      expect(argsSetEffort('codex', args)).toBe(true);
    for (const args of [
      ['--effort', 'low'],
      ['--effort=low'],
      ['--settings', '{"effortLevel":"low"}'],
      ['--settings', '{"env":{"CLAUDE_CODE_EFFORT_LEVEL":"low"}}'],
    ])
      expect(argsSetEffort('claude', args)).toBe(true);
    expect(
      argsSetEffort('codex', ['-c', "plan_mode_reasoning_effort='x'"]),
    ).toBe(false);
    expect(argsSetEffort('claude', ['--permission-mode', 'dontAsk'])).toBe(
      false,
    );
    expect(argsSetEffort('claude', undefined)).toBe(false);
  });

  it('removes CLAUDE_CODE_EFFORT_LEVEL only from a Claude child that gets a flag', () => {
    const env = {
      PATH: '/bin',
      CLAUDE_CODE_EFFORT_LEVEL: 'low',
      Claude_Code_Effort_Level: 'low',
    };
    const options = { ...common, env, requestedEffort: 'high' };
    expect(buildAgentPlan('claude', options).env).toEqual({ PATH: '/bin' });
    // The listener's own environment is not touched.
    expect(env.CLAUDE_CODE_EFFORT_LEVEL).toBe('low');
    expect(buildAgentPlan('codex', options).env).toEqual(env);
    expect(
      buildAgentPlan('claude', { ...options, requestedEffort: null }).env,
    ).toEqual(env);
  });

  it('a custom agent gets GROW_REQUESTED_EFFORT, never a stale or raw value', () => {
    const custom = (requestedEffort: unknown) =>
      buildAgentPlan('custom', {
        ...common,
        exec: './agent.sh',
        env: { GROW_REQUESTED_EFFORT: 'stale' },
        requestedEffort,
      });
    expect(custom('minimal')).toMatchObject({
      command: './agent.sh',
      args: [],
      env: { GROW_REQUESTED_EFFORT: 'low' },
      effort: null,
      requestedEffort: 'low',
    });
    for (const value of [null, undefined, ...HOSTILE])
      expect(custom(value).env).toEqual({});
  });
});

describe('what the local agent supports', () => {
  it('reads the levels from claude --help', () => {
    const help = (option: string) =>
      `Options:\n  --debug            Debug, max output\n${option}  --model <model>    Model, xhigh\n`;
    expect(
      claudeEffortLevels(
        help(
          '  --effort <level>   Effort level for the current session\n                     (low, medium, high, xhigh, max)\n',
        ),
      ),
    ).toEqual([...EFFORT_LEVELS]);
    expect(
      claudeEffortLevels(
        help('  --effort <level>   Effort level (low, medium, high)\n'),
      ),
    ).toEqual(['low', 'medium', 'high']);
    expect(
      claudeEffortLevels(help('  --effort <level>   Effort level\n')),
    ).toEqual(['low', 'medium', 'high']);
    expect(claudeEffortLevels(help(''))).toEqual([]);
    expect(claudeEffortLevels(help('  --effort-x <a>     Other\n'))).toEqual(
      [],
    );
  });

  it('finds the Codex model in --model, --agent-args or config.toml', () => {
    const config = 'model = "from-config"\n[profiles.x]\nmodel = "other"\n';
    expect(codexModel({ model: 'a', agentArgs: ['-m', 'b'], config })).toBe(
      'a',
    );
    for (const agentArgs of [
      ['-m', 'b'],
      ['-mb'],
      ['--model', 'b'],
      ['--model=b'],
      ['-c', 'model="b"'],
      ['-cmodel=b'],
    ])
      expect(codexModel({ agentArgs, config })).toBe('b');
    expect(codexModel({ config })).toBe('from-config');
    expect(
      codexModel({ config: '[profiles.x]\nmodel = "other"\n' }),
    ).toBeNull();
    expect(codexModel({ config: `profile = "x"\n${config}` })).toBeNull();
    expect(codexModel({ agentArgs: ['-p', 'x'], config })).toBeNull();
    expect(codexModel({ agentArgs: ['--oss'], config })).toBeNull();
    expect(codexModel({ config: null })).toBeNull();
  });

  it('reads the levels of a Codex model, and stays safe when it is not known', () => {
    const levels = (...efforts: string[]) =>
      efforts.map((effort) => ({ effort, description: '' }));
    const catalog = JSON.stringify({
      models: [
        {
          slug: 'big',
          supported_reasoning_levels: levels(
            'low',
            'medium',
            'high',
            'xhigh',
            'max',
            'ultra',
          ),
        },
        {
          slug: 'small',
          supported_reasoning_levels: levels('low', 'medium', 'high', 'xhigh'),
        },
        { slug: 'plain', supported_reasoning_levels: [] },
      ],
    });
    expect(codexEffortLevels(catalog, 'big')).toEqual([...EFFORT_LEVELS]);
    expect(codexEffortLevels(catalog, 'small')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    expect(codexEffortLevels(catalog, 'plain')).toEqual([]);
    expect(codexEffortLevels(catalog, null)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ]);
    const basic = ['low', 'medium', 'high'];
    expect(codexEffortLevels(catalog, 'not-listed')).toEqual(basic);
    for (const bad of [null, '', 'not json', 'null', '{}', '{"models":[null]}'])
      expect(codexEffortLevels(bad, null)).toEqual(basic);
  });
});
