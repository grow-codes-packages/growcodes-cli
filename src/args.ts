/**
 * Dependency-free argument parser. Global flags work before or after the
 * command; each command declares its own flags so unknown flags fail early.
 */
import { usageError } from './errors.js';

/** Value kinds a flag can take. */
export type FlagType = 'string' | 'boolean' | 'number' | 'list';

/** Declaration of one flag. */
export interface FlagDef {
  type: FlagType;
  /** One-letter alias (`-p`). */
  alias?: string;
  description?: string;
}

/** Flag declarations keyed by long name (without dashes). */
export type FlagSpec = Record<string, FlagDef>;

/** Parsed flag value. */
export type FlagValue = string | boolean | number | string[];

/** Result of parsing an argv slice. */
export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, FlagValue>;
  /** Tokens after a bare `--`, passed through untouched. */
  rest: string[];
}

/** Flags every command accepts. */
export const GLOBAL_FLAGS: FlagSpec = {
  'api-url': {
    type: 'string',
    description: 'Platform API origin (default https://api.grow.codes)',
  },
  'mcp-url': { type: 'string', description: 'Remote MCP endpoint' },
  project: {
    type: 'string',
    alias: 'p',
    description: 'Project id (default: `growcodes use`)',
  },
  json: { type: 'boolean', description: 'Print machine-readable JSON' },
  help: { type: 'boolean', alias: 'h', description: 'Show help' },
  version: {
    type: 'boolean',
    alias: 'v',
    description: 'Print the CLI version',
  },
};

/**
 * Finds the flag a token names, by long name or one-letter alias.
 *
 * @param spec - Allowed flags.
 * @param token - Raw token without leading dashes.
 * @param short - Whether the token used a single dash.
 */
function lookupFlag(
  spec: FlagSpec,
  token: string,
  short: boolean,
): { name: string; def: FlagDef; negated: boolean } | null {
  if (short) {
    const entry = Object.entries(spec).find(([, def]) => def.alias === token);
    return entry ? { name: entry[0], def: entry[1], negated: false } : null;
  }
  if (spec[token]) return { name: token, def: spec[token], negated: false };
  if (token.startsWith('no-') && spec[token.slice(3)]?.type === 'boolean') {
    return { name: token.slice(3), def: spec[token.slice(3)], negated: true };
  }
  return null;
}

/**
 * Converts a raw flag value to its declared type.
 *
 * @param name - Flag name (for messages).
 * @param def - Flag declaration.
 * @param raw - Raw string value.
 * @param previous - Previous value (lists accumulate).
 */
function coerce(
  name: string,
  def: FlagDef,
  raw: string,
  previous: FlagValue | undefined,
): FlagValue {
  switch (def.type) {
    case 'number': {
      const value = Number(raw);
      if (raw.trim() === '' || !Number.isFinite(value)) {
        throw usageError(`--${name} must be a number`);
      }
      return value;
    }
    case 'boolean':
      if (raw === 'true' || raw === '1') return true;
      if (raw === 'false' || raw === '0') return false;
      throw usageError(`--${name} must be true or false`);
    case 'list':
      return [...(Array.isArray(previous) ? previous : []), raw];
    default:
      return raw;
  }
}

/**
 * Parses argv against a flag spec.
 *
 * @param argv - Arguments without the node/script prefix.
 * @param spec - Allowed flags (global + command).
 * @returns Positionals, typed flags and pass-through rest.
 * @throws CliError on unknown flags or missing values.
 */
export function parseArgs(argv: readonly string[], spec: FlagSpec): ParsedArgs {
  const result: ParsedArgs = { positionals: [], flags: {}, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--') {
      result.rest = argv.slice(i + 1);
      break;
    }
    if (token === '-' || !token.startsWith('-') || /^-\d/.test(token)) {
      result.positionals.push(token);
      continue;
    }
    const short = !token.startsWith('--');
    const body = token.slice(short ? 1 : 2);
    const eq = body.indexOf('=');
    const key = eq >= 0 ? body.slice(0, eq) : body;
    const inline = eq >= 0 ? body.slice(eq + 1) : undefined;
    const found = lookupFlag(spec, key, short);
    if (!found) throw usageError(`Unknown option ${short ? '-' : '--'}${key}`);
    const { name, def, negated } = found;
    if (def.type === 'boolean') {
      if (negated && inline !== undefined) {
        throw usageError(`--no-${name} does not take a value`);
      }
      result.flags[name] = negated
        ? false
        : inline === undefined
          ? true
          : coerce(name, def, inline, undefined);
      continue;
    }
    let raw = inline;
    if (raw === undefined) {
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith('--') && next !== '--')) {
        throw usageError(`--${name} requires a value`);
      }
      if (next === '--') throw usageError(`--${name} requires a value`);
      raw = next;
      i++;
    }
    result.flags[name] = coerce(name, def, raw, result.flags[name]);
  }
  return result;
}

/**
 * Returns the leading positional words (the command path candidates),
 * skipping global flags and their values.
 *
 * @param argv - Full argv.
 * @param maxDepth - Maximum number of words to return.
 */
export function leadingWords(argv: readonly string[], maxDepth = 2): string[] {
  const words: string[] = [];
  for (let i = 0; i < argv.length && words.length < maxDepth; i++) {
    const token = argv[i];
    if (token === '--') break;
    if (token.startsWith('-') && token !== '-') {
      const short = !token.startsWith('--');
      const body = token.slice(short ? 1 : 2);
      if (body.includes('=')) continue;
      const found = lookupFlag(GLOBAL_FLAGS, body, short);
      if (!found) break;
      if (found.def.type !== 'boolean') i++;
      continue;
    }
    words.push(token);
  }
  return words;
}

/**
 * Reads a string flag.
 *
 * @param flags - Parsed flags.
 * @param name - Flag name.
 */
export function flagString(
  flags: Record<string, FlagValue>,
  name: string,
): string | undefined {
  const value = flags[name];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Reads a number flag.
 *
 * @param flags - Parsed flags.
 * @param name - Flag name.
 */
export function flagNumber(
  flags: Record<string, FlagValue>,
  name: string,
): number | undefined {
  const value = flags[name];
  return typeof value === 'number' ? value : undefined;
}

/**
 * Reads a boolean flag (absent = false).
 *
 * @param flags - Parsed flags.
 * @param name - Flag name.
 */
export function flagBool(
  flags: Record<string, FlagValue>,
  name: string,
): boolean {
  return flags[name] === true;
}

/**
 * Reads a list flag (absent = empty).
 *
 * @param flags - Parsed flags.
 * @param name - Flag name.
 */
export function flagList(
  flags: Record<string, FlagValue>,
  name: string,
): string[] {
  const value = flags[name];
  return Array.isArray(value) ? value : [];
}
