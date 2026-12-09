/**
 * Pure editors for harness config files: JSON `mcpServers` maps, TOML tables
 * (Codex) and marker-delimited Markdown blocks (AGENTS.md / GEMINI.md).
 * Everything else in the user's files is preserved.
 */

/**
 * Returns JSON text with `<key>[name] = entry`, keeping all other content.
 *
 * @param existing - Current file content (null when missing).
 * @param name - Server name.
 * @param entry - Server entry.
 * @param key - Map key (`mcpServers`).
 */
export function upsertJsonMcpServer(
  existing: Record<string, unknown> | null,
  name: string,
  entry: Record<string, unknown>,
  key = 'mcpServers',
): { text: string; previous: unknown } {
  const doc: Record<string, unknown> = { ...(existing ?? {}) };
  const current = doc[key];
  const servers: Record<string, unknown> =
    current && typeof current === 'object' && !Array.isArray(current)
      ? { ...(current as Record<string, unknown>) }
      : {};
  const previous = servers[name] ?? null;
  servers[name] = entry;
  doc[key] = servers;
  return { text: `${JSON.stringify(doc, null, 2)}\n`, previous };
}

/**
 * Removes `<key>[name]` from a JSON config.
 *
 * @param existing - Current content.
 * @param name - Server name.
 * @param key - Map key.
 */
export function removeJsonMcpServer(
  existing: Record<string, unknown> | null,
  name: string,
  key = 'mcpServers',
): { text: string; removed: boolean } {
  const doc: Record<string, unknown> = { ...(existing ?? {}) };
  const servers = doc[key];
  if (
    !servers ||
    typeof servers !== 'object' ||
    !(name in (servers as object))
  ) {
    return { text: `${JSON.stringify(doc, null, 2)}\n`, removed: false };
  }
  const copy = { ...(servers as Record<string, unknown>) };
  delete copy[name];
  doc[key] = copy;
  return { text: `${JSON.stringify(doc, null, 2)}\n`, removed: true };
}

/**
 * Encodes a TOML basic string.
 *
 * @param value - Raw string.
 */
export function tomlString(value: string): string {
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(
      /[\u0000-\u001f\u007f]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
    )}"`;
}

/**
 * Normalises a TOML table header name (`a."b".c` → `a.b.c`).
 *
 * @param raw - Text between the brackets.
 */
export function normalizeTableName(raw: string): string {
  return raw
    .split('.')
    .map((part) =>
      part
        .trim()
        .replace(/^"(.*)"$/, '$1')
        .replace(/^'(.*)'$/, '$1'),
    )
    .join('.');
}

/**
 * Splits TOML text into lines tagged with the table they belong to, ignoring
 * header-looking lines inside multi-line strings.
 *
 * @param text - TOML text.
 */
function tagTomlLines(
  text: string,
): Array<{ line: string; table: string; header: boolean }> {
  const out: Array<{ line: string; table: string; header: boolean }> = [];
  let table = '';
  let inMulti: '"""' | "'''" | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (inMulti) {
      if (line.split(inMulti).length % 2 === 0) inMulti = null;
      out.push({ line, table, header: false });
      continue;
    }
    const header = /^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line);
    if (header) {
      table = normalizeTableName(header[1]);
      out.push({ line, table, header: true });
      continue;
    }
    for (const quote of ['"""', "'''"] as const) {
      if (line.split(quote).length % 2 === 0) inMulti = quote;
    }
    out.push({ line, table, header: false });
  }
  return out;
}

/**
 * Replaces (or appends) a TOML table and its sub-tables, e.g.
 * `[mcp_servers.grow]` + `[mcp_servers.grow.env]`. Also drops an inline
 * `grow = {…}` / `grow.x = …` entry under `[mcp_servers]`.
 *
 * @param text - Current TOML (empty when the file is new).
 * @param table - Table name, e.g. `mcp_servers.grow`.
 * @param block - New table text including its header line(s).
 */
export function upsertTomlTable(
  text: string,
  table: string,
  block: string,
): { text: string; replaced: boolean } {
  const parent = table.split('.').slice(0, -1).join('.');
  const leaf = table.split('.').pop() as string;
  const inlineKey = new RegExp(
    `^\\s*["']?${leaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*(=|\\.)`,
  );
  let replaced = false;
  const kept = tagTomlLines(text).filter(({ line, table: owner, header }) => {
    const ours = owner === table || owner.startsWith(`${table}.`);
    if (ours) {
      replaced = true;
      return false;
    }
    if (!header && parent && owner === parent && inlineKey.test(line)) {
      replaced = true;
      return false;
    }
    return true;
  });
  const body = kept
    .map((entry) => entry.line)
    .join('\n')
    .replace(/\s+$/, '');
  return { text: `${body ? `${body}\n\n` : ''}${block.trim()}\n`, replaced };
}

/**
 * Replaces the block between `<!-- <marker>:begin … -->` and
 * `<!-- <marker>:end -->`, or appends it. The new block must carry its own
 * markers.
 *
 * @param text - Current Markdown (empty when new).
 * @param block - New block including both markers.
 * @param marker - Marker name (`grow-codes`).
 */
export function upsertMarkedBlock(
  text: string,
  block: string,
  marker = 'grow-codes',
): { text: string; replaced: boolean } {
  const pattern = new RegExp(
    `<!-- ${marker}:begin[^>]*-->[\\s\\S]*?<!-- ${marker}:end -->`,
  );
  const trimmed = block.trim();
  if (pattern.test(text))
    return { text: text.replace(pattern, () => trimmed), replaced: true };
  const base = text.replace(/\s+$/, '');
  return { text: `${base ? `${base}\n\n` : ''}${trimmed}\n`, replaced: false };
}

/**
 * Removes the block between `<!-- <marker>:begin … -->` and
 * `<!-- <marker>:end -->` (and the blank lines around it).
 *
 * @param text - Current Markdown.
 * @param marker - Marker name (`grow-codes`).
 */
export function removeMarkedBlock(
  text: string,
  marker = 'grow-codes',
): { text: string; removed: boolean } {
  const pattern = new RegExp(
    `\\n*<!-- ${marker}:begin[^>]*-->[\\s\\S]*?<!-- ${marker}:end -->\\n*`,
  );
  if (!pattern.test(text)) return { text, removed: false };
  const rest = text.replace(pattern, '\n\n').trim();
  return { text: rest ? `${rest}\n` : '', removed: true };
}

/**
 * Wraps content in grow-codes markers.
 *
 * @param content - Block body.
 * @param version - Pack version for the begin marker.
 * @param marker - Marker name.
 */
export function wrapMarkedBlock(
  content: string,
  version: string,
  marker = 'grow-codes',
): string {
  return `<!-- ${marker}:begin v${version} -->\n${content.trim()}\n<!-- ${marker}:end -->`;
}

/**
 * Removes YAML frontmatter and generated-file comments from a Markdown file.
 *
 * @param text - Markdown text.
 */
export function stripFrontmatter(text: string): string {
  return text
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
    .replace(/^<!--[\s\S]*?-->\s*/, '')
    .trim();
}

/**
 * Reads a YAML frontmatter scalar (`trigger: always_on`).
 *
 * @param text - Markdown text.
 * @param key - Key.
 */
export function frontmatterValue(text: string, key: string): string | null {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!fm) return null;
  const line = fm[1].split(/\r?\n/).find((l) => l.startsWith(`${key}:`));
  return line
    ? line
        .slice(key.length + 1)
        .trim()
        .replace(/^"(.*)"$/, '$1')
    : null;
}
