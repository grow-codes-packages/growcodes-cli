import { describe, expect, it } from 'vitest';
import {
  GLOBAL_FLAGS,
  flagBool,
  flagList,
  flagNumber,
  flagString,
  leadingWords,
  parseArgs,
  type FlagSpec,
} from '../src/args.js';
import { CliError } from '../src/errors.js';

const SPEC: FlagSpec = {
  ...GLOBAL_FLAGS,
  lines: { type: 'number', alias: 'n' },
  scope: { type: 'list' },
  browser: { type: 'boolean' },
  file: { type: 'string', alias: 'f' },
};

describe('parseArgs', () => {
  it('parses positionals, long flags, inline values and aliases', () => {
    const r = parseArgs(
      [
        'logs',
        'api',
        '--lines',
        '20',
        '--project=p-1',
        '-f',
        'x.json',
        '--json',
      ],
      SPEC,
    );
    expect(r.positionals).toEqual(['logs', 'api']);
    expect(flagNumber(r.flags, 'lines')).toBe(20);
    expect(flagString(r.flags, 'project')).toBe('p-1');
    expect(flagString(r.flags, 'file')).toBe('x.json');
    expect(flagBool(r.flags, 'json')).toBe(true);
  });

  it('supports -p and -n short aliases', () => {
    const r = parseArgs(['-p', 'abc', '-n', '5'], SPEC);
    expect(r.flags).toMatchObject({ project: 'abc', lines: 5 });
  });

  it('negates booleans with --no-', () => {
    expect(parseArgs(['--no-browser'], SPEC).flags.browser).toBe(false);
    expect(parseArgs(['--browser=false'], SPEC).flags.browser).toBe(false);
    expect(parseArgs(['--browser=true'], SPEC).flags.browser).toBe(true);
  });

  it('rejects a value on a negated flag', () => {
    expect(() => parseArgs(['--no-browser=1'], SPEC)).toThrow(CliError);
  });

  it('accumulates list flags', () => {
    const r = parseArgs(['--scope', 'a', '--scope=b'], SPEC);
    expect(flagList(r.flags, 'scope')).toEqual(['a', 'b']);
    expect(flagList({}, 'scope')).toEqual([]);
  });

  it('keeps everything after -- as rest', () => {
    const r = parseArgs(
      ['stack-vm', 'exec', 'api', '--', 'ls', '-la', '--json'],
      SPEC,
    );
    expect(r.positionals).toEqual(['stack-vm', 'exec', 'api']);
    expect(r.rest).toEqual(['ls', '-la', '--json']);
    expect(r.flags.json).toBeUndefined();
  });

  it('treats - and negative numbers as positionals', () => {
    expect(parseArgs(['-', '-5'], SPEC).positionals).toEqual(['-', '-5']);
  });

  it('allows a value starting with a dash only inline', () => {
    expect(parseArgs(['--file=--weird'], SPEC).flags.file).toBe('--weird');
    expect(() => parseArgs(['--file', '--json'], SPEC)).toThrow(
      /requires a value/,
    );
  });

  it('fails on unknown flags, missing values and bad numbers', () => {
    expect(() => parseArgs(['--nope'], SPEC)).toThrow(/Unknown option --nope/);
    expect(() => parseArgs(['-z'], SPEC)).toThrow(/Unknown option -z/);
    expect(() => parseArgs(['--lines'], SPEC)).toThrow(/requires a value/);
    expect(() => parseArgs(['--lines', 'ten'], SPEC)).toThrow(
      /must be a number/,
    );
    expect(() => parseArgs(['--lines='], SPEC)).toThrow(/must be a number/);
    expect(() => parseArgs(['--file', '--'], SPEC)).toThrow(/requires a value/);
    expect(() => parseArgs(['--json=maybe'], SPEC)).toThrow(/true or false/);
  });

  it('usage errors carry exit code 2', () => {
    try {
      parseArgs(['--nope'], SPEC);
    } catch (error) {
      expect((error as CliError).exitCode).toBe(2);
    }
  });
});

describe('leadingWords', () => {
  it('skips global flags and their values', () => {
    expect(
      leadingWords(['--project', 'p', '--json', 'stack', 'start']),
    ).toEqual(['stack', 'start']);
    expect(leadingWords(['--api-url=https://x', 'whoami'])).toEqual(['whoami']);
    expect(leadingWords(['-p', 'x', 'spec', 'get'])).toEqual(['spec', 'get']);
  });

  it('stops at command flags and at --', () => {
    expect(leadingWords(['logs', '--lines', '5', 'api'])).toEqual(['logs']);
    expect(leadingWords(['--', 'x'])).toEqual([]);
  });

  it('honours maxDepth', () => {
    expect(leadingWords(['a', 'b', 'c'], 3)).toEqual(['a', 'b', 'c']);
    expect(leadingWords(['a', 'b', 'c'])).toEqual(['a', 'b']);
  });
});
