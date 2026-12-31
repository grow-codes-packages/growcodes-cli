/**
 * Command registry, resolution and help text.
 */
import { GLOBAL_FLAGS, type FlagSpec } from '../args.js';
import { VERSION } from '../version.js';
import { adsCommands } from './ads.js';
import { authCommands } from './auth.js';
import { configCommands } from './config.js';
import { connectCommands } from './connect.js';
import { doctorCommands } from './doctor.js';
import { featureNoteCommands } from './feature-notes.js';
import { listenCommands } from './listen.js';
import { mcpCommands } from './mcp.js';
import { projectMemoryCommands } from './project-memory.js';
import { projectCommands } from './project.js';
import { setupCommands } from './setup.js';
import { stackCommands } from './stack.js';
import type { CommandDef } from './types.js';
import { updateCommands } from './update.js';
import { lifeSignalCommands } from './workflow-heartbeat.js';
import { ownerQuestionCommands } from './workflow-questions.js';
import { workflowCommands } from './workflow.js';
import { workspaceCommands } from './workspace.js';

/** Every command, in help order. */
export const COMMANDS: readonly CommandDef[] = [
  ...authCommands,
  ...projectCommands,
  ...featureNoteCommands,
  ...projectMemoryCommands,
  ...adsCommands,
  ...stackCommands,
  ...workspaceCommands,
  ...workflowCommands,
  ...lifeSignalCommands,
  ...ownerQuestionCommands,
  ...listenCommands,
  ...setupCommands,
  ...mcpCommands,
  ...connectCommands,
  ...doctorCommands,
  ...updateCommands,
  ...configCommands,
];

/** Help sections: title → first command word. */
const SECTIONS: Array<[string, string[]]> = [
  ['Account', ['login', 'logout', 'whoami', 'use', 'config']],
  [
    'Project',
    ['projects', 'status', 'spec', 'features', 'plan', 'logo', 'memory'],
  ],
  ['Advertising', ['ads']],
  ['Stack', ['stack', 'services', 'logs', 'stack-vm']],
  ['Sandbox workspace', ['workspace']],
  ['Workflows', ['workflow', 'listen']],
  ['Harnesses', ['setup', 'mcp', 'connect']],
  ['Maintenance', ['doctor', 'update']],
];

/**
 * Finds the command for the leading words (longest match first).
 *
 * @param words - Leading positional words.
 * @returns The command, or null with the group word when only a group matched.
 */
export function resolveCommand(words: readonly string[]): {
  command: CommandDef | null;
  group: string | null;
} {
  for (let depth = Math.min(words.length, 2); depth >= 1; depth--) {
    const key = words.slice(0, depth).join(' ');
    const command = COMMANDS.find((c) => c.path.join(' ') === key);
    if (command) return { command, group: null };
  }
  const first = words[0];
  const group =
    first && COMMANDS.some((c) => c.path[0] === first) ? first : null;
  return { command: null, group };
}

/**
 * Renders a flag list.
 *
 * @param spec - Flags.
 */
function flagLines(spec: FlagSpec): string[] {
  return Object.entries(spec).map(([name, def]) => {
    const value =
      def.type === 'boolean' ? '' : def.type === 'number' ? ' <n>' : ' <value>';
    const left = `${def.alias ? `-${def.alias}, ` : '    '}--${name}${value}`;
    return `  ${left.padEnd(30)} ${def.description ?? ''}`.trimEnd();
  });
}

/**
 * Help for one command.
 *
 * @param command - Command.
 */
export function commandHelp(command: CommandDef): string {
  return [
    `Usage: growcodes ${command.usage}`,
    '',
    command.summary,
    ...(command.details ? ['', command.details] : []),
    ...(command.flags && Object.keys(command.flags).length
      ? ['', 'Options:', ...flagLines(command.flags)]
      : []),
    '',
    'Global options:',
    ...flagLines(GLOBAL_FLAGS),
  ].join('\n');
}

/**
 * Help for a command group (`stack`, `workflow`, …).
 *
 * @param group - First command word.
 */
export function groupHelp(group: string): string {
  const commands = COMMANDS.filter((c) => c.path[0] === group);
  const width = Math.max(...commands.map((c) => c.usage.length));
  return [
    `Commands of growcodes ${group}:`,
    '',
    ...commands.map(
      (c) => `  growcodes ${c.usage.padEnd(Math.min(width, 60))}  ${c.summary}`,
    ),
    '',
    `Run \`growcodes ${group} <command> --help\` for details.`,
  ].join('\n');
}

/**
 * General help.
 */
export function generalHelp(): string {
  const lines = [
    `growcodes ${VERSION} — work on Grow Codes projects from your terminal and connect AI harnesses.`,
    '',
    'Usage: growcodes <command> [options]',
  ];
  for (const [title, words] of SECTIONS) {
    lines.push('', `${title}:`);
    for (const command of COMMANDS.filter((c) => words.includes(c.path[0]))) {
      lines.push(`  ${command.path.join(' ').padEnd(30)} ${command.summary}`);
    }
  }
  lines.push(
    '',
    'Global options:',
    ...flagLines(GLOBAL_FLAGS),
    '',
    'Exit codes: 0 ok, 1 remote failure, 2 usage error, 3 not logged in, 4 access blocked (plan/terms/kill switch).',
    'Environment: GROWCODES_API_URL, GROWCODES_MCP_URL, GROWCODES_PROJECT, GROWCODES_TOKEN, GROWCODES_CONFIG_DIR, GROWCODES_TOKEN_STORE=file.',
  );
  return lines.join('\n');
}
