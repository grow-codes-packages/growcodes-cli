/**
 * Unit tests for the skills pack library: frontmatter, reference
 * extraction, templating, source validation (negative cases) and drift
 * detection. Run: node --test skills/test
 */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  PACK_ROOT,
  cliRefProblem,
  diffGenerated,
  extractCliRefs,
  extractQuotedToolNames,
  extractToolRefs,
  formatFrontmatter,
  loadSource,
  parseFrontmatter,
  renderPack,
  renderTemplate,
  validateSource,
} from '../scripts/lib.mjs';

/**
 * Deep-copies the real sources so a test can break one thing.
 * @returns {ReturnType<typeof loadSource>} Independent copy.
 */
function freshSource() {
  return structuredClone(loadSource());
}

/**
 * Returns the skill with that name from a source copy.
 * @param {ReturnType<typeof loadSource>} source - Sources.
 * @param {string} name - Skill name.
 * @returns {ReturnType<typeof loadSource>['skills'][number]} Skill.
 */
function skillOf(source, name) {
  const skill = source.skills.find((entry) => entry.name === name);
  assert.ok(skill, `skill ${name} exists`);
  return skill;
}

/**
 * Asserts that one of the problems matches.
 * @param {string[]} errors - Validation problems.
 * @param {RegExp} pattern - Expected problem.
 */
function assertProblem(errors, pattern) {
  assert.ok(
    errors.some((error) => pattern.test(error)),
    `expected a problem matching ${pattern}, got:\n${errors.join('\n')}`,
  );
}

describe('parseFrontmatter', () => {
  it('parses plain, double-quoted and single-quoted values', () => {
    const { data, body } = parseFrontmatter(
      '---\nname: grow-x\ndescription: "a: b \\"c\\""\nother: \'it\'\'s\'\n# comment\n---\n# Body\n',
    );
    assert.deepEqual(data, {
      name: 'grow-x',
      description: 'a: b "c"',
      other: "it's",
    });
    assert.equal(body, '# Body\n');
  });

  it('accepts CRLF line endings', () => {
    const { data } = parseFrontmatter('---\r\nname: a\r\n---\r\nbody');
    assert.equal(data.name, 'a');
  });

  it('rejects a file without frontmatter', () => {
    assert.throws(
      () => parseFrontmatter('# no frontmatter'),
      /missing frontmatter/,
    );
  });

  it('rejects an unclosed block', () => {
    assert.throws(() => parseFrontmatter('---\nname: a\n'), /not closed/);
  });

  it('rejects a line that is not key: value', () => {
    assert.throws(
      () => parseFrontmatter('---\n- item\n---\n'),
      /invalid frontmatter line/,
    );
  });
});

describe('formatFrontmatter', () => {
  it('round-trips values with colons, quotes and unicode', () => {
    const description =
      'Ask first: "stop" the stack — never publish; 100% sure?';
    const text = formatFrontmatter([
      ['name', 'grow-safety'],
      ['description', description],
    ]);
    assert.match(text, /^---\nname: grow-safety\n/);
    assert.deepEqual(parseFrontmatter(`${text}body`).data, {
      name: 'grow-safety',
      description,
    });
  });
});

describe('extractToolRefs', () => {
  it('finds tool and prompt names and ignores token prefixes', () => {
    const refs = extractToolRefs(
      'Call `grow_whoami`, then mcp__grow__grow_claim_node; prompt grow_work_next_step. Tokens: `grow_hat_`, grow_upk_.',
    );
    assert.deepEqual([...refs].sort(), [
      'grow_claim_node',
      'grow_whoami',
      'grow_work_next_step',
    ]);
  });

  it('does not treat skill names (hyphenated) as tools', () => {
    assert.equal(extractToolRefs('the `grow-work-next-step` skill').size, 0);
  });
});

describe('extractCliRefs', () => {
  it('finds commands and subcommands in inline code', () => {
    const refs = extractCliRefs(
      'Run `growcodes stack-vm update-service-file` or `growcodes whoami` and `growcodes spec get --json`.',
    );
    assert.deepEqual(
      refs.map(({ command, sub }) => [command, sub]),
      [
        ['stack-vm', 'update-service-file'],
        ['whoami', null],
        ['spec', 'get'],
      ],
    );
  });

  it('ignores the bare binary name and placeholders', () => {
    assert.equal(
      extractCliRefs('the `growcodes` CLI, `growcodes <command> --help`')
        .length,
      0,
    );
  });
});

describe('cliRefProblem', () => {
  const cli = { stack: ['start', 'stop'], features: ['', 'get'], logs: [] };

  it('accepts known commands, bare commands and positional arguments', () => {
    assert.equal(cliRefProblem({ command: 'stack', sub: 'start' }, cli), null);
    assert.equal(cliRefProblem({ command: 'features', sub: null }, cli), null);
    assert.equal(cliRefProblem({ command: 'logs', sub: 'api' }, cli), null);
  });

  it('rejects unknown commands, unknown subcommands and missing subcommands', () => {
    assert.equal(
      cliRefProblem({ command: 'publish', sub: null }, cli),
      'unknown CLI command',
    );
    assert.equal(
      cliRefProblem({ command: 'stack', sub: 'destroy' }, cli),
      'unknown CLI subcommand',
    );
    assert.equal(
      cliRefProblem({ command: 'stack', sub: null }, cli),
      'CLI command needs a subcommand',
    );
  });
});

describe('extractQuotedToolNames', () => {
  it('collects quoted grow_* literals only', () => {
    const names = extractQuotedToolNames(
      "const a = 'grow_whoami'; name: \"grow_exec\", `grow_git`; grow_unquoted; 'grow_hat_'",
    );
    assert.deepEqual([...names].sort(), [
      'grow_exec',
      'grow_git',
      'grow_whoami',
    ]);
  });
});

describe('renderTemplate', () => {
  const source = loadSource();

  it('phrases skill references per harness', () => {
    assert.equal(
      renderTemplate('{{skill:grow-safety}}', 'claude', source),
      'the `grow-safety` skill',
    );
    assert.equal(
      renderTemplate('{{skill:grow-safety}}', 'agentskills', source),
      'the `grow-safety` skill',
    );
    assert.equal(
      renderTemplate('{{skill:grow-safety}}', 'antigravity', source),
      'the `grow-safety` rule',
    );
    assert.equal(
      renderTemplate('{{skill:grow-work-next-step}}', 'antigravity', source),
      'the `grow-work-next-step` skill',
    );
  });

  it('fills version and MCP placeholders', () => {
    assert.equal(
      renderTemplate(
        '{{version}} {{mcpServerName}} {{mcpUrl}}',
        'codex',
        source,
      ),
      `${source.version} ${source.pack.mcpServerName} ${source.pack.mcpUrl}`,
    );
  });

  it('rejects unknown placeholders and skills', () => {
    assert.throws(
      () => renderTemplate('{{secret}}', 'claude', source),
      /unknown placeholder/,
    );
    assert.throws(
      () => renderTemplate('{{skill:grow-nope}}', 'claude', source),
      /unknown skill/,
    );
  });
});

describe('validateSource negative cases', () => {
  it('accepts the real pack', () => {
    assert.deepEqual(validateSource(loadSource()), []);
  });

  it('rejects a tool that is not in the MCP snapshot', () => {
    const source = freshSource();
    skillOf(source, 'grow-stack-ops').body += '\nUse `grow_publish_project`.\n';
    assertProblem(
      validateSource(source),
      /unknown Grow tool or prompt grow_publish_project/,
    );
  });

  it('rejects an unknown CLI command and subcommand', () => {
    const source = freshSource();
    skillOf(source, 'grow-stack-ops').body +=
      '\nRun `growcodes publish` and `growcodes stack destroy`.\n';
    const errors = validateSource(source);
    assertProblem(errors, /unknown CLI command in `growcodes publish`/);
    assertProblem(
      errors,
      /unknown CLI subcommand in `growcodes stack destroy`/,
    );
  });

  it('rejects a missing required skill', () => {
    const source = freshSource();
    source.skills = source.skills.filter(
      (skill) => skill.name !== 'grow-safety',
    );
    assertProblem(
      validateSource(source),
      /required skill grow-safety is missing/,
    );
  });

  it('rejects long, multi-line or tagged descriptions', () => {
    const source = freshSource();
    skillOf(source, 'grow-safety').description = 'x'.repeat(501);
    skillOf(source, 'grow-stack-ops').description =
      'Operate the stack <script>alert(1)</script> safely please';
    const errors = validateSource(source);
    assertProblem(errors, /grow-safety.md: description has 501 characters/);
    assertProblem(
      errors,
      /grow-stack-ops.md: description must be one line without < or >/,
    );
  });

  it('rejects bad names, reserved words and file name mismatches', () => {
    const source = freshSource();
    skillOf(source, 'grow-safety').name = 'Grow_Safety';
    skillOf(source, 'grow-stack-ops').name = 'claude-stack-ops';
    const errors = validateSource(source);
    assertProblem(errors, /name "Grow_Safety" must be lowercase kebab-case/);
    assertProblem(errors, /must not contain reserved words/);
    assertProblem(errors, /file name must be claude-stack-ops.md/);
  });

  it('rejects a version mismatch between VERSION and the tool snapshot', () => {
    const source = freshSource();
    source.tools.schemaVersion = '0.9.0';
    assertProblem(
      validateSource(source),
      /schemaVersion 0.9.0 differs from VERSION/,
    );
    source.version = 'v1';
    assertProblem(validateSource(source), /not semver/);
  });

  it('rejects a snapshot tool that no skill covers', () => {
    const source = freshSource();
    source.tools.tools.push({ name: 'grow_new_tool', group: 'project' });
    assertProblem(
      validateSource(source),
      /tool grow_new_tool is not covered by any skill/,
    );
  });

  it('rejects unknown frontmatter keys and bad Antigravity kinds', () => {
    const source = freshSource();
    skillOf(source, 'grow-safety').frontmatter['allowed-tools'] = 'Bash';
    skillOf(source, 'grow-safety').trigger = 'glob';
    skillOf(source, 'grow-work-next-step').trigger = 'always_on';
    skillOf(source, 'grow-system-design').antigravity = 'workflow';
    const errors = validateSource(source);
    assertProblem(errors, /unknown frontmatter key "allowed-tools"/);
    assertProblem(errors, /grow-safety.md: an Antigravity rule needs trigger/);
    assertProblem(
      errors,
      /grow-work-next-step.md: an Antigravity skill takes no trigger/,
    );
    assertProblem(
      errors,
      /grow-system-design.md: antigravity must be "rule" or "skill"/,
    );
  });

  it('rejects a body with an unknown placeholder', () => {
    const source = freshSource();
    skillOf(source, 'grow-safety').body += '\n{{token}}\n';
    assertProblem(validateSource(source), /unknown placeholder \{\{token\}\}/);
  });

  it('checks references against the live MCP definitions and the shared contract', () => {
    const errors = validateSource(loadSource(), {
      knownTools: new Set(['grow_whoami']),
      knownContractNames: new Set(['grow_whoami']),
    });
    assertProblem(errors, /grow_exec is not defined by the public MCP server/);
    assertProblem(errors, /grow_exec is not in the shared harness contract/);
    assert.ok(!errors.some((error) => /grow_whoami is not/.test(error)));
  });

  it('rejects unknown tools in the AGENTS.md snippet', () => {
    const source = freshSource();
    source.agentsSnippet += '\nCall grow_drop_database.\n';
    assertProblem(
      validateSource(source),
      /agents-snippet.md: unknown Grow tool grow_drop_database/,
    );
  });
});

describe('diffGenerated', () => {
  const dir = mkdtempSync(join(tmpdir(), 'growcodes-skills-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('reports changed, missing and stale files', () => {
    cpSync(PACK_ROOT, dir, { recursive: true });
    const rendered = renderPack(loadSource(dir));
    assert.deepEqual(diffGenerated(rendered, dir), {
      changed: [],
      missing: [],
      stale: [],
    });

    writeFileSync(
      join(dir, 'claude/skills/grow-safety/SKILL.md'),
      'edited by hand',
    );
    rmSync(join(dir, 'codex/AGENTS.md'));
    writeFileSync(
      join(dir, 'antigravity/.agents/rules/old-rule.md'),
      'left over',
    );
    assert.deepEqual(diffGenerated(rendered, dir), {
      changed: ['claude/skills/grow-safety/SKILL.md'],
      missing: ['codex/AGENTS.md'],
      stale: ['antigravity/.agents/rules/old-rule.md'],
    });
  });
});
