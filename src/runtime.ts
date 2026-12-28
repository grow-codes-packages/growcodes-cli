/**
 * Injectable process environment (I/O, subprocesses, network, clock) so every
 * command is testable without touching the real machine.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nodeAgentSpawner, type AgentSpawner } from './listen/agents.js';
import { abortableSleep } from './listen/sse.js';
import type { PathEnv } from './paths.js';

/** Result of running a subprocess. */
export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  /** Set when the process could not be started (e.g. ENOENT). */
  error?: Error;
}

/** Subprocess runner. Secrets must be passed via `input`, never argv. */
export interface CommandRunner {
  /**
   * Runs a program without a shell.
   *
   * @param command - Program name or path.
   * @param args - Arguments.
   * @param options - Optional stdin text and timeout.
   */
  run(
    command: string,
    args: readonly string[],
    options?: { input?: string; timeoutMs?: number },
  ): Promise<RunResult>;
  /**
   * Resolves a program on PATH.
   *
   * @param command - Program name.
   */
  which(command: string): Promise<string | null>;
}

/** Writable text stream. */
export interface TextSink {
  write(text: string): unknown;
}

/** Standard streams. */
export interface Io {
  stdout: TextSink;
  stderr: TextSink;
  stdin: NodeJS.ReadableStream;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
}

/** Everything a command may use from the outside world. */
export interface Runtime extends PathEnv {
  io: Io;
  runner: CommandRunner;
  fetch: typeof fetch;
  cwd: string;
  now(): number;
  /** Sleeps; an aborted signal ends it early. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** Opens a URL in the user's browser; resolves false when that failed. */
  openUrl(url: string): Promise<boolean>;
  /** Absolute path of the node binary running the CLI. */
  execPath: string;
  /** Absolute path of the CLI entry script (bin/growcodes.js). */
  scriptPath: string;
  /** Root of the installed package (contains `skills/`). */
  packageRoot: string;
  /** Starts the local agents of `growcodes listen` (absent in tests that do not need it). */
  agentSpawner?: AgentSpawner;
  /**
   * Calls `handler` on Ctrl+C (SIGINT) and SIGTERM until the returned function
   * is called. While subscribed, the default "exit on Ctrl+C" is off.
   */
  onInterrupt?(handler: () => void): () => void;
  /** Process id of the program that started the CLI (absent in most tests). */
  parentPid?: number;
  /** Whether a process still runs. */
  processAlive?(pid: number): boolean;
  /**
   * Ends the process after `ms` if something still keeps it alive; a process
   * with nothing left to do ends at once (absent in tests).
   */
  exitWithin?(ms: number): void;
}

/**
 * Resolves a command on PATH, honouring PATHEXT on Windows.
 *
 * @param command - Program name.
 * @param env - Environment.
 * @param platform - OS.
 */
export function whichSync(
  command: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
): string | null {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const dirs = (env.PATH || env.Path || '').split(p.delimiter).filter(Boolean);
  const exts =
    platform === 'win32'
      ? ['', ...(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';')]
      : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = p.join(dir, command + ext.toLowerCase());
      const upper = p.join(dir, command + ext);
      for (const file of new Set([candidate, upper])) {
        try {
          if (fs.statSync(file).isFile()) return file;
        } catch {
          // keep searching
        }
      }
    }
  }
  return null;
}

/**
 * Subprocess runner backed by `child_process.spawn` (no shell).
 *
 * @param env - Environment to resolve PATH against.
 * @param platform - OS.
 */
export function nodeCommandRunner(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
): CommandRunner {
  return {
    run(command, args, options = {}) {
      return new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let settled = false;
        const finish = (result: RunResult): void => {
          if (settled) return;
          settled = true;
          resolve(result);
        };
        let child;
        try {
          child = spawn(command, [...args], {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
            timeout: options.timeoutMs ?? 30_000,
          });
        } catch (error) {
          finish({ status: null, stdout, stderr, error: error as Error });
          return;
        }
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => (stdout += chunk));
        child.stderr.on('data', (chunk: string) => (stderr += chunk));
        child.on('error', (error) =>
          finish({ status: null, stdout, stderr, error }),
        );
        child.on('close', (status) => finish({ status, stdout, stderr }));
        child.stdin.on('error', () => undefined);
        child.stdin.end(options.input ?? '');
      });
    },
    async which(command) {
      return whichSync(command, env, platform);
    },
  };
}

/**
 * Opens a URL with the OS handler (`open`, `xdg-open`, `explorer`).
 *
 * @param runner - Subprocess runner.
 * @param platform - OS.
 * @param url - http(s) URL to open.
 */
export async function openUrlWith(
  runner: CommandRunner,
  platform: NodeJS.Platform,
  url: string,
): Promise<boolean> {
  if (!/^https?:\/\//i.test(url)) return false;
  const [command, args] =
    platform === 'darwin'
      ? ['open', [url]]
      : platform === 'win32'
        ? ['explorer.exe', [url]]
        : ['xdg-open', [url]];
  const result = await runner.run(command, args, { timeoutMs: 10_000 });
  // explorer.exe exits 1 even on success.
  return !result.error && (result.status === 0 || platform === 'win32');
}

/**
 * Builds the real runtime for the running process.
 */
export function createNodeRuntime(): Runtime {
  const env = process.env as Record<string, string | undefined>;
  const runner = nodeCommandRunner(env, process.platform);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const packageRoot = path.resolve(here, '..');
  return {
    platform: process.platform,
    env,
    homedir: os.homedir(),
    io: {
      stdout: process.stdout,
      stderr: process.stderr,
      stdin: process.stdin,
      stdinIsTTY: Boolean(process.stdin.isTTY),
      stdoutIsTTY: Boolean(process.stdout.isTTY),
    },
    runner,
    fetch: globalThis.fetch.bind(globalThis),
    cwd: process.cwd(),
    now: () => Date.now(),
    sleep: (ms, signal) =>
      signal
        ? abortableSleep(ms, signal)
        : new Promise((resolve) => setTimeout(resolve, ms)),
    openUrl: (url) => openUrlWith(runner, process.platform, url),
    execPath: process.execPath,
    scriptPath: path.join(packageRoot, 'bin', 'growcodes.js'),
    packageRoot,
    agentSpawner: nodeAgentSpawner(process.platform, (command) =>
      whichSync(command, env, process.platform),
    ),
    onInterrupt(handler) {
      process.on('SIGINT', handler);
      process.on('SIGTERM', handler);
      return () => {
        process.off('SIGINT', handler);
        process.off('SIGTERM', handler);
      };
    },
    // Read now: on Linux and macOS it changes when the parent ends.
    parentPid: process.ppid,
    processAlive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // EPERM: it runs, but belongs to somebody else.
        return (error as NodeJS.ErrnoException).code !== 'ESRCH';
      }
    },
    exitWithin(ms) {
      setTimeout(() => process.exit(), ms).unref();
    },
  };
}

/**
 * Reads all of stdin as UTF-8 text.
 *
 * @param stdin - Input stream.
 */
export async function readAllText(
  stdin: NodeJS.ReadableStream,
): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) {
    chunks.push(
      typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer),
    );
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Reads all of stdin as bytes.
 *
 * @param stdin - Input stream.
 */
export async function readAllBytes(
  stdin: NodeJS.ReadableStream,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) {
    chunks.push(
      typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer),
    );
  }
  return Buffer.concat(chunks);
}
