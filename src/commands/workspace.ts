/**
 * Workspace commands for the project sandbox (`workspace …`) and stack VM
 * services (`stack-vm …`, target `service:<name>`), all over the Platform API
 * (no SSH).
 */
import { flagBool, flagNumber, flagString, type FlagSpec } from '../args.js';
import {
  EXEC_TIMEOUT_MAX_SECONDS,
  SANDBOX_EXEC_MAX_SECONDS,
  WORKSPACE_FILE_MAX_BYTES,
} from '../constants.js';
import { usageError } from '../errors.js';
import { writeFileAtomic } from '../fs-utils.js';
import { longCall } from '../long-call.js';
import type {
  HarnessTiming,
  WorkspaceExecResult,
  WorkspaceWriteResult,
} from '../wire-types.js';
import {
  FILE_FLAG,
  YES_FLAG,
  localPath,
  parseJson,
  readBytesInput,
  readTextInput,
  requireArg,
  requireConfirm,
  seg,
} from './helpers.js';
import { optionalUuid, serviceName } from './stack.js';
import type { CommandContext, CommandDef } from './types.js';

/**
 * Time limit of `exec` without `--timeout`. A longer command outlives a plain
 * request, see `long-call.ts`.
 */
const DEFAULT_EXEC_SECONDS = 120;

/** Allowed git operations. */
export const GIT_OPS = ['status', 'diff', 'commit', 'push', 'pull'] as const;

/** One text replacement of `update-service-file` / `patch`. */
export interface WorkspaceEdit {
  oldText: string;
  newText: string;
}

/**
 * Validates a workspace path (relative or absolute inside the workspace;
 * the server confines it too).
 *
 * @param value - Path text.
 */
export function workspacePath(value: string): string {
  if (!value || value.includes('\0'))
    throw usageError('Invalid workspace path');
  if (value.split(/[\\/]+/).includes('..'))
    throw usageError('Workspace paths must not contain ".."');
  return value;
}

/**
 * Chooses the transfer encoding: utf8 for valid text, base64 otherwise.
 *
 * @param bytes - File bytes.
 */
export function encodeContent(bytes: Buffer): {
  content: string;
  encoding: 'utf8' | 'base64';
} {
  const text = bytes.toString('utf8');
  if (!bytes.includes(0) && Buffer.from(text, 'utf8').equals(bytes))
    return { content: text, encoding: 'utf8' };
  return { content: bytes.toString('base64'), encoding: 'base64' };
}

/**
 * Decodes a file read result into bytes.
 *
 * @param value - `{content, encoding}` from the API (or a bare string).
 */
export function decodeContent(value: unknown): Buffer {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  const record = (value ?? {}) as { content?: unknown; encoding?: unknown };
  if (typeof record.content !== 'string') return Buffer.alloc(0);
  return record.encoding === 'base64'
    ? Buffer.from(record.content, 'base64')
    : Buffer.from(record.content, 'utf8');
}

/**
 * Quotes argv tokens into one POSIX shell command string.
 *
 * @param tokens - Command tokens.
 */
export function joinCommand(tokens: readonly string[]): string {
  return tokens
    .map((token) =>
      /^[A-Za-z0-9_@%+=:,./-]+$/.test(token)
        ? token
        : `'${token.replace(/'/g, `'\\''`)}'`,
    )
    .join(' ');
}

/**
 * Parses an edits document: `[{oldText,newText}]` or `{edits:[…]}`.
 *
 * @param value - Parsed JSON.
 */
export function parseEdits(value: unknown): WorkspaceEdit[] {
  const list = Array.isArray(value)
    ? value
    : (value as { edits?: unknown })?.edits;
  if (!Array.isArray(list) || list.length === 0)
    throw usageError('Edits must be a non-empty array of {oldText, newText}');
  return list.map((item, i) => {
    const edit = item as Partial<WorkspaceEdit>;
    if (
      typeof edit?.oldText !== 'string' ||
      typeof edit?.newText !== 'string' ||
      edit.oldText === ''
    ) {
      throw usageError(
        `Edit #${i + 1} needs a non-empty oldText and a newText string`,
      );
    }
    return { oldText: edit.oldText, newText: edit.newText };
  });
}

/** Target fields sent in the query or body of every workspace call. */
export interface TargetParams {
  target: string;
  sandboxId?: string;
}

/** `--sandbox-id` flag (sandbox commands only). */
const SANDBOX_ID_FLAG: FlagSpec = {
  'sandbox-id': {
    type: 'string',
    description:
      "Work in this sandbox (a lease's workspace.sandboxId) instead of the project sandbox",
  },
};

/**
 * Sandbox target with the optional `--sandbox-id`.
 *
 * @param ctx - Command context.
 */
function sandboxTarget(ctx: CommandContext): TargetParams {
  const sandboxId = optionalUuid(
    flagString(ctx.args.flags, 'sandbox-id'),
    'sandbox-id',
  );
  return sandboxId ? { target: 'sandbox', sandboxId } : { target: 'sandbox' };
}

/**
 * Validates `--expected-sha256` (64 hex, or `absent` when allowed).
 *
 * @param value - Flag value.
 * @param allowAbsent - Whether `absent` (file must not exist) is allowed.
 */
export function expectedSha(
  value: string | undefined,
  allowAbsent: boolean,
): string | undefined {
  if (value === undefined) return undefined;
  const text = value.trim().toLowerCase();
  if (/^[a-f0-9]{64}$/.test(text) || (allowAbsent && text === 'absent'))
    return text;
  throw usageError(
    `--expected-sha256 must be 64 hex characters${allowAbsent ? ' or "absent"' : ''}`,
  );
}

/** How a command family finds its target and arguments. */
interface Family {
  /** Command word (`workspace` | `stack-vm`). */
  word: string;
  /** Positional arguments before the command's own ones. */
  offset: number;
  /** Usage prefix for the target. */
  targetUsage: string;
  /** Resolves `{ target, sandboxId? }` from positionals and flags. */
  target(ctx: CommandContext): TargetParams;
  /** Flags every command of the family takes. */
  flags: FlagSpec;
  /** Name of the patch subcommand. */
  patchWord: string;
  /** Longest run of a command on this target (seconds). */
  execMaxSeconds: number;
  /** What the server keeps of each output stream. */
  outputLimit: string;
}

/** Sandbox family. */
const SANDBOX: Family = {
  word: 'workspace',
  offset: 0,
  targetUsage: '',
  target: sandboxTarget,
  flags: SANDBOX_ID_FLAG,
  patchWord: 'patch',
  execMaxSeconds: SANDBOX_EXEC_MAX_SECONDS,
  outputLimit: 'the first 128 KB',
};

/** Stack VM family. */
const STACK_VM: Family = {
  word: 'stack-vm',
  offset: 1,
  targetUsage: '<service> ',
  target: (ctx) => ({
    target: `service:${serviceName(requireArg(ctx, 0, 'service'))}`,
  }),
  flags: {},
  patchWord: 'update-service-file',
  execMaxSeconds: EXEC_TIMEOUT_MAX_SECONDS,
  outputLimit: 'the last 64 KB',
};

/**
 * Workspace API path of the selected project.
 *
 * @param ctx - Command context.
 * @param leaf - Path under `workspace/`.
 */
async function wsPath(ctx: CommandContext, leaf: string): Promise<string> {
  return `projects/${seg(await ctx.projectId())}/workspace/${leaf}`;
}

/** `--timing` flag (`exec` and `put`). */
const TIMING_FLAG: FlagSpec = {
  timing: {
    type: 'boolean',
    description:
      'Show where the time went, on stderr (--json always includes it)',
  },
};

/**
 * Prints the time split when `--timing` asks for it.
 *
 * @param ctx - Command context.
 * @param timing - Times of the answer, if the server sent them.
 */
function printTiming(ctx: CommandContext, timing?: HarnessTiming): void {
  if (!flagBool(ctx.args.flags, 'timing')) return;
  ctx.out.info(
    timing
      ? `[total ${timing.totalMs} ms = queue ${timing.queueMs} ms + transport ${timing.transportMs} ms + command ${timing.commandMs} ms]`
      : '[the server did not report times]',
  );
}

/**
 * Prints an exec result and returns the remote exit code.
 *
 * @param ctx - Command context.
 * @param result - Exec result.
 * @param outputLimit - What the server keeps of each stream.
 */
function printExec(
  ctx: CommandContext,
  result: WorkspaceExecResult,
  outputLimit: string,
): number {
  if (ctx.out.json) {
    ctx.out.result(result);
  } else {
    if (result.stdout)
      ctx.out.raw(
        result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`,
      );
    if (result.stderr)
      ctx.rt.io.stderr.write(
        result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`,
      );
    if (result.truncated)
      ctx.out.info(
        `[output truncated: only ${outputLimit} of each stream are kept]`,
      );
    if (result.timedOut) ctx.out.info('[command timed out]');
    printTiming(ctx, result.timing);
  }
  if (result.timedOut) return 124;
  if (typeof result.exitCode === 'number')
    return Math.min(Math.max(result.exitCode, 0), 255);
  return 1;
}

/**
 * Builds the commands of one family.
 *
 * @param f - Family description.
 */
function familyCommands(f: Family): CommandDef[] {
  const o = f.offset;
  const commands: CommandDef[] = [
    {
      path: [f.word, 'get'],
      summary: `Read a file from the ${f.word === 'workspace' ? 'sandbox' : 'service'} workspace`,
      usage: `${f.word} get ${f.targetUsage}<path> [--out <file>]`,
      maxArgs: o + 1,
      flags: {
        ...f.flags,
        out: {
          type: 'string',
          alias: 'o',
          description: 'Save to a local file instead of printing',
        },
      },
      async run(ctx) {
        const target = f.target(ctx);
        const path = workspacePath(requireArg(ctx, o, 'path'));
        const result = await ctx
          .api()
          .request('GET', await wsPath(ctx, 'file'), {
            query: { ...target, path },
          });
        const out = flagString(ctx.args.flags, 'out');
        if (out) {
          const bytes = decodeContent(result);
          await writeFileAtomic(localPath(ctx, out), bytes, 0o644);
          ctx.out.result(
            { saved: out, bytes: bytes.length },
            () => `Saved ${bytes.length} bytes to ${out}.`,
          );
          return;
        }
        if (ctx.out.json) ctx.out.result(result);
        else ctx.out.raw(decodeContent(result).toString('utf8'));
      },
    },
    {
      path: [f.word, 'put'],
      summary: 'Write a whole file (local file or stdin)',
      usage: `${f.word} put ${f.targetUsage}<path> --file <local|-> [--expected-sha256 <hex|absent>] [--no-create-dirs] [--timing]`,
      maxArgs: o + 1,
      flags: {
        ...f.flags,
        ...FILE_FLAG,
        ...TIMING_FLAG,
        'expected-sha256': {
          type: 'string',
          description:
            'Only write if the current file has this SHA-256 ("absent" = must not exist)',
        },
        'create-dirs': {
          type: 'boolean',
          description:
            'Create missing folders (default on; --no-create-dirs to refuse)',
        },
      },
      async run(ctx) {
        const target = f.target(ctx);
        const path = workspacePath(requireArg(ctx, o, 'path'));
        const source = flagString(ctx.args.flags, 'file');
        if (source === undefined) throw usageError('Provide --file <local|->');
        const expected = expectedSha(
          flagString(ctx.args.flags, 'expected-sha256'),
          true,
        );
        const bytes = await readBytesInput(ctx, source);
        if (bytes.length > WORKSPACE_FILE_MAX_BYTES)
          throw usageError('Files must be 2 MB or smaller');
        const body = {
          ...target,
          path,
          ...encodeContent(bytes),
          ...(expected ? { expectedSha256: expected } : {}),
          ...(ctx.args.flags['create-dirs'] === false
            ? { createDirs: false }
            : {}),
        };
        const result = await ctx
          .api()
          .request<WorkspaceWriteResult | null>(
            'PUT',
            await wsPath(ctx, 'file'),
            { body },
          );
        ctx.out.result(
          result ?? { written: true, path, bytes: bytes.length },
          () => `Wrote ${bytes.length} bytes to ${path}.`,
        );
        printTiming(ctx, result?.timing);
      },
    },
    {
      path: [f.word, f.patchWord],
      summary: 'Replace exact text in a file (one or more edits)',
      usage: `${f.word} ${f.patchWord} ${f.targetUsage}<path> (--old <text> --new <text> | --edits <edits.json|->)`,
      maxArgs: o + 1,
      flags: {
        ...f.flags,
        'expected-sha256': {
          type: 'string',
          description: 'Only patch if the current file has this SHA-256',
        },
        old: { type: 'string', description: 'Exact text to replace' },
        new: { type: 'string', description: 'Replacement text' },
        edits: {
          type: 'string',
          description: 'JSON file with [{oldText,newText}] (- = stdin)',
        },
      },
      async run(ctx) {
        const target = f.target(ctx);
        const path = workspacePath(requireArg(ctx, o, 'path'));
        const editsFile = flagString(ctx.args.flags, 'edits');
        const oldText = flagString(ctx.args.flags, 'old');
        const newText = flagString(ctx.args.flags, 'new');
        let edits: WorkspaceEdit[];
        if (editsFile !== undefined) {
          if (oldText !== undefined || newText !== undefined)
            throw usageError('Use either --edits or --old/--new');
          edits = parseEdits(
            parseJson(
              await readTextInput(ctx, editsFile, 'the edits'),
              'Edits',
            ),
          );
        } else {
          if (oldText === undefined || newText === undefined)
            throw usageError('Provide --old and --new, or --edits');
          edits = parseEdits([{ oldText, newText }]);
        }
        const expected = expectedSha(
          flagString(ctx.args.flags, 'expected-sha256'),
          false,
        );
        const body = {
          ...target,
          path,
          edits,
          ...(expected ? { expectedSha256: expected } : {}),
        };
        const result = await ctx
          .api()
          .request('PATCH', await wsPath(ctx, 'file'), { body });
        ctx.out.result(
          result ?? { updated: true, path },
          () =>
            `Updated ${path} (${edits.length} edit${edits.length === 1 ? '' : 's'}).`,
        );
      },
    },
    {
      path: [f.word, 'rm'],
      summary: 'Delete a file (needs --yes)',
      usage: `${f.word} rm ${f.targetUsage}<path> --yes [--recursive]`,
      maxArgs: o + 1,
      flags: {
        ...f.flags,
        ...YES_FLAG,
        recursive: {
          type: 'boolean',
          alias: 'r',
          description: 'Delete a folder and its contents',
        },
      },
      async run(ctx) {
        const target = f.target(ctx);
        const path = workspacePath(requireArg(ctx, o, 'path'));
        const recursive = flagBool(ctx.args.flags, 'recursive');
        requireConfirm(
          ctx,
          `This deletes ${path}${recursive ? ' and everything in it' : ''}`,
        );
        const result = await ctx
          .api()
          .request('DELETE', await wsPath(ctx, 'file'), {
            query: {
              ...target,
              path,
              confirm: true,
              ...(recursive ? { recursive: true } : {}),
            },
          });
        ctx.out.result(
          result ?? { deleted: true, path },
          () => `Deleted ${path}.`,
        );
      },
    },
    {
      path: [f.word, 'tree'],
      summary: 'List a directory',
      usage: `${f.word} tree ${f.targetUsage}[path] [--depth <1-5>]`,
      maxArgs: o + 1,
      flags: {
        ...f.flags,
        depth: { type: 'number', description: 'Depth (1-5, default 2)' },
      },
      async run(ctx) {
        const target = f.target(ctx);
        const path = workspacePath(ctx.args.positionals[o] ?? '.');
        const depth = flagNumber(ctx.args.flags, 'depth') ?? 2;
        if (!Number.isInteger(depth) || depth < 1 || depth > 5)
          throw usageError('--depth must be 1-5');
        ctx.out.result(
          await ctx.api().request('GET', await wsPath(ctx, 'tree'), {
            query: { ...target, path, depth },
          }),
        );
      },
    },
    {
      path: [f.word, 'search'],
      summary: 'Search file contents',
      usage: `${f.word} search ${f.targetUsage}<query> [--path <dir>] [--glob <name-pattern>] [--regex] [--ignore-case] [--max-results <n>]`,
      maxArgs: o + 1,
      flags: {
        ...f.flags,
        path: { type: 'string', description: 'Folder to search in' },
        glob: {
          type: 'string',
          description: 'File name pattern, e.g. *.ts (no "/")',
        },
        regex: {
          type: 'boolean',
          description: 'Treat the query as a regular expression',
        },
        'ignore-case': {
          type: 'boolean',
          alias: 'i',
          description: 'Case-insensitive search',
        },
        'max-results': {
          type: 'number',
          description: 'Maximum matches (1-500, default 100)',
        },
      },
      async run(ctx) {
        const target = f.target(ctx);
        const query = requireArg(ctx, o, 'query');
        if (/[\0\n\r]/.test(query))
          throw usageError('The query must be a single line');
        const dir = flagString(ctx.args.flags, 'path');
        const glob = flagString(ctx.args.flags, 'glob');
        if (
          glob !== undefined &&
          (!glob.trim() || /[\u0000-\u001f/\\]/.test(glob))
        ) {
          throw usageError(
            '--glob is a file name pattern without "/" (e.g. *.ts); use --path for folders',
          );
        }
        const maxResults = flagNumber(ctx.args.flags, 'max-results');
        if (
          maxResults !== undefined &&
          (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 500)
        ) {
          throw usageError('--max-results must be 1-500');
        }
        const body = {
          ...target,
          query,
          ...(dir ? { path: workspacePath(dir) } : {}),
          ...(glob ? { glob } : {}),
          ...(flagBool(ctx.args.flags, 'regex') ? { regex: true } : {}),
          ...(flagBool(ctx.args.flags, 'ignore-case')
            ? { caseSensitive: false }
            : {}),
          ...(maxResults !== undefined ? { maxResults } : {}),
        };
        ctx.out.result(
          await ctx
            .api()
            .request('POST', await wsPath(ctx, 'search'), { body }),
        );
      },
    },
    {
      path: [f.word, 'exec'],
      summary: `Run a shell command (no SSH; ≤ ${f.execMaxSeconds} s; exit code is passed through)`,
      usage: `${f.word} exec ${f.targetUsage}[--cwd <dir>] [--timeout <s>] [--timing] -- <command…>`,
      maxArgs: o + 1,
      allowRest: true,
      details: `Output: ${f.outputLimit} of stdout and of stderr are kept.`,
      flags: {
        ...f.flags,
        ...TIMING_FLAG,
        cwd: { type: 'string', description: 'Working directory' },
        timeout: {
          type: 'number',
          description: `Timeout in seconds (default ${DEFAULT_EXEC_SECONDS}, max ${f.execMaxSeconds})`,
        },
      },
      async run(ctx) {
        const target = f.target(ctx);
        const inline = ctx.args.positionals[o];
        const command = ctx.args.rest.length
          ? joinCommand(ctx.args.rest)
          : inline;
        if (!command || !command.trim())
          throw usageError('Provide the command after --');
        if (ctx.args.rest.length && inline !== undefined)
          throw usageError(
            'Pass the command either after -- or as one argument',
          );
        const timeoutSeconds =
          flagNumber(ctx.args.flags, 'timeout') ?? DEFAULT_EXEC_SECONDS;
        if (
          !Number.isInteger(timeoutSeconds) ||
          timeoutSeconds < 1 ||
          timeoutSeconds > EXEC_TIMEOUT_MAX_SECONDS
        ) {
          throw usageError(`--timeout must be 1-${EXEC_TIMEOUT_MAX_SECONDS}`);
        }
        const cwd = flagString(ctx.args.flags, 'cwd');
        const body = {
          ...target,
          command,
          timeoutSeconds,
          ...(cwd ? { cwd: workspacePath(cwd) } : {}),
        };
        const path = await wsPath(ctx, 'exec');
        const result =
          timeoutSeconds > DEFAULT_EXEC_SECONDS
            ? await longCall<WorkspaceExecResult>(ctx, {
                tool: 'grow_exec',
                args: { projectId: await ctx.projectId(), ...body },
                path,
                body,
                timeoutMs: (timeoutSeconds + 45) * 1000,
              })
            : await ctx.api().request<WorkspaceExecResult>('POST', path, {
                body,
                timeoutMs: (timeoutSeconds + 30) * 1000,
              });
        return printExec(ctx, result, f.outputLimit);
      },
    },
    {
      path: [f.word, 'git'],
      summary: 'Git status/diff/commit/push/pull in the workspace',
      usage: `${f.word} git ${f.targetUsage}<status|diff|commit|push|pull> [--message <m>] [--cwd <repo dir>]`,
      maxArgs: o + 1,
      flags: {
        ...f.flags,
        message: { type: 'string', alias: 'm', description: 'Commit message' },
        cwd: {
          type: 'string',
          description: 'Repository folder inside the workspace',
        },
      },
      async run(ctx) {
        const target = f.target(ctx);
        const op = requireArg(ctx, o, 'op') as (typeof GIT_OPS)[number];
        if (!GIT_OPS.includes(op))
          throw usageError(`git op must be one of ${GIT_OPS.join(', ')}`);
        const message = flagString(ctx.args.flags, 'message');
        if (op === 'commit' && !message?.trim())
          throw usageError('git commit needs --message');
        const cwd = flagString(ctx.args.flags, 'cwd');
        const body = {
          ...target,
          op,
          ...(message ? { message } : {}),
          ...(cwd ? { cwd: workspacePath(cwd) } : {}),
        };
        ctx.out.result(
          await ctx.api().request('POST', await wsPath(ctx, 'git'), {
            body,
            timeoutMs: 660_000,
          }),
          (value) => {
            const r = (value ?? {}) as {
              stdout?: string;
              stderr?: string;
              exitCode?: number | null;
            };
            return typeof r.stdout === 'string'
              ? `${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}`.trimEnd() ||
                  `exit ${r.exitCode ?? '-'}`
              : JSON.stringify(value, null, 2);
          },
        );
      },
    },
  ];
  return commands;
}

/** Sandbox-only command: ensure the harness sandbox exists. */
const ensureSandbox: CommandDef = {
  path: ['workspace', 'ensure'],
  summary: "Create or resume the project's harness sandbox",
  usage: 'workspace ensure [--no-mount-stack-workspaces] [--sandbox-id <id>]',
  flags: {
    ...SANDBOX_ID_FLAG,
    'mount-stack-workspaces': {
      type: 'boolean',
      description:
        "Mount the stack services' code at /workspace/stack (default on)",
    },
  },
  async run(ctx) {
    const { sandboxId } = sandboxTarget(ctx);
    const body = {
      ...(sandboxId ? { sandboxId } : {}),
      ...(ctx.args.flags['mount-stack-workspaces'] === false
        ? { mountStackWorkspaces: false }
        : {}),
    };
    ctx.out.result(
      await ctx.api().request('POST', await wsPath(ctx, 'sandbox'), {
        body,
        timeoutMs: 300_000,
      }),
    );
  },
};

/** Workspace and stack VM commands. */
export const workspaceCommands: CommandDef[] = [
  ensureSandbox,
  ...familyCommands(SANDBOX),
  ...familyCommands(STACK_VM),
];
