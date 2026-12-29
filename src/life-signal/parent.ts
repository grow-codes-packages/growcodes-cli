/**
 * Finds the app that started this command, so that a `--loop` ends with it.
 *
 * The direct parent is mostly a shell, which proves nothing: it may end at
 * once while the app goes on (`command &`), or stay after the app was killed.
 * So the first program above the shells counts.
 */
import fs from 'node:fs/promises';
import type { Runtime } from '../runtime.js';

/** Longest chain of parents that is followed. */
const DEPTH_MAX = 20;

/** Programs that only pass a command on. */
const SHELLS = new Set([
  'sh',
  'bash',
  'zsh',
  'fish',
  'dash',
  'ksh',
  'ash',
  'busybox',
  'cmd',
  'powershell',
  'pwsh',
  'timeout',
  'nohup',
  'env',
]);

/** One running program. */
export interface ProcessInfo {
  ppid: number;
  name: string;
}

/** Windows: one line `pid ppid name` per program. */
const WINDOWS_LIST =
  "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.Name }";

/**
 * Whether a program is a shell.
 *
 * @param name - Name or path, e.g. `-zsh`, `/bin/bash`, `powershell.exe`.
 */
export function isShell(name: string): boolean {
  const base = name.trim().split(/[\\/]/).pop() ?? '';
  return SHELLS.has(
    base
      .replace(/^-/, '')
      .replace(/\.exe$/i, '')
      .toLowerCase(),
  );
}

/**
 * Reads lines of `pid ppid name`.
 *
 * @param text - Output of `ps` or PowerShell.
 */
export function parseProcessList(text: string): Map<number, ProcessInfo> {
  const list = new Map<number, ProcessInfo>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (match)
      list.set(Number(match[1]), { ppid: Number(match[2]), name: match[3] });
  }
  return list;
}

/**
 * First program above the shells.
 *
 * @param pid - Direct parent.
 * @param lookup - Reads one program.
 * @returns Its process id, or null when it is not known or is the system.
 */
export async function appAbove(
  pid: number,
  lookup: (pid: number) => Promise<ProcessInfo | null>,
): Promise<number | null> {
  let current = pid;
  for (let depth = 0; depth < DEPTH_MAX && current > 1; depth += 1) {
    const info = await lookup(current);
    if (!info) return null;
    if (!isShell(info.name)) return current;
    current = info.ppid;
  }
  return null;
}

/**
 * Reads one program from `/proc` (Linux; `ps` is missing in small images).
 *
 * @param pid - Process id.
 */
async function fromProc(pid: number): Promise<ProcessInfo | null> {
  try {
    const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
    // pid (name) state ppid ...; the name may contain spaces and brackets.
    const end = stat.lastIndexOf(')');
    return {
      name: stat.slice(stat.indexOf('(') + 1, end),
      ppid: Number(stat.slice(end + 2).split(' ')[1]),
    };
  } catch {
    return null;
  }
}

/**
 * Finds the app that started this command.
 *
 * @param rt - Runtime.
 * @returns Its process id, or null when it cannot be told; then only the time
 *   without work ends the loop.
 */
export async function findApp(rt: Runtime): Promise<number | null> {
  if (!rt.parentPid) return null;
  const parent = rt.parentPid;
  if (rt.platform === 'linux') return appAbove(parent, fromProc);
  const [command, args] =
    rt.platform === 'win32'
      ? [
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_LIST],
        ]
      : ['ps', ['-A', '-o', 'pid=,ppid=,comm=']];
  const result = await rt.runner.run(command, args, { timeoutMs: 30_000 });
  const list = parseProcessList(result.stdout);
  return appAbove(parent, async (pid) => list.get(pid) ?? null);
}
