import { describe, expect, it } from 'vitest';
import {
  frontmatterValue,
  normalizeTableName,
  removeJsonMcpServer,
  stripFrontmatter,
  tomlString,
  upsertJsonMcpServer,
  upsertMarkedBlock,
  upsertTomlTable,
  wrapMarkedBlock,
} from '../src/connect/config-files.js';

describe('JSON mcpServers', () => {
  it('adds the server and keeps everything else', () => {
    const existing = {
      globalShortcut: 'Ctrl+Space',
      mcpServers: { other: { command: 'x' } },
    };
    const { text, previous } = upsertJsonMcpServer(existing, 'grow', {
      command: 'node',
      args: ['g.js', 'mcp'],
    });
    expect(JSON.parse(text)).toEqual({
      globalShortcut: 'Ctrl+Space',
      mcpServers: {
        other: { command: 'x' },
        grow: { command: 'node', args: ['g.js', 'mcp'] },
      },
    });
    expect(previous).toBeNull();
    expect(text.endsWith('\n')).toBe(true);
  });

  it('replaces an existing entry and reports it', () => {
    const { text, previous } = upsertJsonMcpServer(
      { mcpServers: { grow: { url: 'old' } } },
      'grow',
      { serverUrl: 'new' },
    );
    expect(previous).toEqual({ url: 'old' });
    expect(JSON.parse(text).mcpServers.grow).toEqual({ serverUrl: 'new' });
  });

  it('creates the map in a new or broken document', () => {
    expect(
      JSON.parse(upsertJsonMcpServer(null, 'grow', { a: 1 }).text),
    ).toEqual({ mcpServers: { grow: { a: 1 } } });
    expect(
      JSON.parse(
        upsertJsonMcpServer({ mcpServers: [] }, 'grow', { a: 1 }).text,
      ),
    ).toEqual({ mcpServers: { grow: { a: 1 } } });
  });

  it('keeps Windows paths intact', () => {
    const { text } = upsertJsonMcpServer(null, 'grow', {
      command: 'C:\\Program Files\\nodejs\\node.exe',
      args: [
        'C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\@grow-codes\\cli\\bin\\growcodes.js',
        'mcp',
      ],
    });
    expect(JSON.parse(text).mcpServers.grow.command).toBe(
      'C:\\Program Files\\nodejs\\node.exe',
    );
  });

  it('removes a server', () => {
    expect(
      removeJsonMcpServer({ mcpServers: { grow: {}, x: {} } }, 'grow'),
    ).toEqual({
      text: `${JSON.stringify({ mcpServers: { x: {} } }, null, 2)}\n`,
      removed: true,
    });
    expect(removeJsonMcpServer(null, 'grow').removed).toBe(false);
  });
});

describe('TOML', () => {
  it('escapes basic strings (Windows backslashes, quotes, control chars)', () => {
    expect(tomlString('C:\\Users\\u\\node.exe')).toBe(
      '"C:\\\\Users\\\\u\\\\node.exe"',
    );
    expect(tomlString('say "hi"\n\t')).toBe('"say \\"hi\\"\\n\\t"');
    expect(tomlString('\u0001')).toBe('"\\u0001"');
  });

  it('normalises quoted table names', () => {
    expect(normalizeTableName('mcp_servers."grow" ')).toBe('mcp_servers.grow');
    expect(normalizeTableName(" mcp_servers . 'grow'")).toBe(
      'mcp_servers.grow',
    );
  });

  it('appends a new table to an empty or existing file', () => {
    expect(
      upsertTomlTable('', 'mcp_servers.grow', '[mcp_servers.grow]\nurl = "u"\n')
        .text,
    ).toBe('[mcp_servers.grow]\nurl = "u"\n');
    const r = upsertTomlTable(
      'model = "o3"\n\n[mcp_servers.other]\ncommand = "x"\n',
      'mcp_servers.grow',
      '[mcp_servers.grow]\nurl = "u"',
    );
    expect(r.replaced).toBe(false);
    expect(r.text).toBe(
      'model = "o3"\n\n[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.grow]\nurl = "u"\n',
    );
  });

  it('replaces the table and its sub-tables but nothing else', () => {
    const before = [
      'model = "o3"',
      '[mcp_servers.grow]',
      'command = "old"',
      '[mcp_servers.grow.env]',
      'A = "1"',
      '[mcp_servers."grow".tools]',
      'x = 1',
      '[mcp_servers.growth]',
      'command = "keep"',
      '[profiles.fast]',
      'model = "x"',
    ].join('\n');
    const r = upsertTomlTable(
      before,
      'mcp_servers.grow',
      '[mcp_servers.grow]\nurl = "new"',
    );
    expect(r.replaced).toBe(true);
    expect(r.text).not.toContain('old');
    expect(r.text).not.toContain('A = "1"');
    expect(r.text).toContain('[mcp_servers.growth]\ncommand = "keep"');
    expect(r.text).toContain('[profiles.fast]');
    expect(r.text.match(/\[mcp_servers\.grow\]/g)).toHaveLength(1);
  });

  it('ignores header-looking lines inside multi-line strings', () => {
    const before = 'instructions = """\n[mcp_servers.grow]\nnot a table\n"""\n';
    const r = upsertTomlTable(
      before,
      'mcp_servers.grow',
      '[mcp_servers.grow]\nurl = "u"',
    );
    expect(r.replaced).toBe(false);
    expect(r.text).toContain('[mcp_servers.grow]\nnot a table\n"""');
  });

  it('drops an inline entry under [mcp_servers]', () => {
    const before =
      '[mcp_servers]\ngrow = { url = "old" }\nother = { url = "x" }\n';
    const r = upsertTomlTable(
      before,
      'mcp_servers.grow',
      '[mcp_servers.grow]\nurl = "new"',
    );
    expect(r.replaced).toBe(true);
    expect(r.text).not.toContain('old');
    expect(r.text).toContain('other = { url = "x" }');
  });

  it('is idempotent', () => {
    const block = '[mcp_servers.grow]\nurl = "u"';
    const once = upsertTomlTable('a = 1\n', 'mcp_servers.grow', block).text;
    expect(upsertTomlTable(once, 'mcp_servers.grow', block).text).toBe(once);
  });

  it('handles CRLF files', () => {
    const r = upsertTomlTable(
      'a = 1\r\n[mcp_servers.grow]\r\nurl = "old"\r\n',
      'mcp_servers.grow',
      '[mcp_servers.grow]\nurl = "new"',
    );
    expect(r.text).toBe('a = 1\n\n[mcp_servers.grow]\nurl = "new"\n');
  });
});

describe('marked Markdown blocks', () => {
  const block = wrapMarkedBlock('Use Grow.', '1.0.0');

  it('wraps with versioned markers', () => {
    expect(block).toBe(
      '<!-- grow-codes:begin v1.0.0 -->\nUse Grow.\n<!-- grow-codes:end -->',
    );
  });

  it('appends then replaces in place, keeping user text', () => {
    const first = upsertMarkedBlock('# My rules\n', block);
    expect(first.replaced).toBe(false);
    expect(first.text).toBe(`# My rules\n\n${block}\n`);
    const next = upsertMarkedBlock(
      `${first.text}\nMore of mine.\n`,
      wrapMarkedBlock('Use Grow v2. $& $1', '2.0.0'),
    );
    expect(next.replaced).toBe(true);
    expect(next.text).toContain('# My rules');
    expect(next.text).toContain('More of mine.');
    expect(next.text).toContain('Use Grow v2. $& $1');
    expect(next.text).not.toContain('v1.0.0');
  });

  it('strips frontmatter and the generated comment, and reads frontmatter values', () => {
    const md =
      '---\ntrigger: always_on\ndescription: "Hi"\n---\n<!-- generated -->\n\n# Title\nBody';
    expect(stripFrontmatter(md)).toBe('# Title\nBody');
    expect(frontmatterValue(md, 'trigger')).toBe('always_on');
    expect(frontmatterValue(md, 'description')).toBe('Hi');
    expect(frontmatterValue('# no fm', 'trigger')).toBeNull();
    expect(frontmatterValue(md, 'missing')).toBeNull();
  });
});
