/**
 * Notes that an agent works with `growcodes`: the sign of life a
 * `workflow heartbeat --loop` looks for.
 */
import { flagString } from '../args.js';
import type { CommandContext, CommandDef } from '../commands/types.js';
import { LeaseNotes } from './notes.js';

/** Workflow commands that work on one job → position of its lease id. */
const JOB_COMMANDS: Record<string, number> = {
  claim: 0,
  instructions: 0,
  submit: 0,
  fail: 0,
  'call-tool': 0,
  ask: 0,
  answers: 0,
  withdraw: 0,
  subtasks: 1,
};

/** Command groups that work on a project without naming a job. */
const PROJECT_GROUPS = new Set([
  'workspace',
  'stack',
  'stack-vm',
  'services',
  'logs',
  'spec',
  'features',
  'plan',
  'logo',
]);

/**
 * What a command works on. Life signals, waiting, lists and status reads are
 * no work: a leftover timer or a poll would look like an agent.
 *
 * @param ctx - Command context.
 * @param command - Command.
 * @returns Lease id, project id, or null for a command that is no work.
 */
async function workTarget(
  ctx: CommandContext,
  command: CommandDef,
): Promise<string | null> {
  const [group, action] = command.path;
  const { positionals, flags } = ctx.args;
  if (group === 'memory')
    return action === 'list'
      ? null
      : (flagString(flags, 'lease-id') ?? ctx.projectId());
  if (group === 'workflow') {
    if (action === 'heartbeat')
      return !flags.loop &&
        (flagString(flags, 'progress-file') ?? flagString(flags, 'message'))
        ? (positionals[0] ?? null)
        : null;
    const at = JOB_COMMANDS[action];
    return at === undefined ? null : (positionals[at] ?? null);
  }
  return PROJECT_GROUPS.has(group) ? ctx.projectId() : null;
}

/**
 * Runs a command and notes the work before and after it, because one command
 * may take many minutes.
 *
 * @param ctx - Command context.
 * @param command - Command.
 */
export async function runNotingWork(
  ctx: CommandContext,
  command: CommandDef,
): Promise<number | void> {
  const target = await workTarget(ctx, command).catch(() => null);
  if (!target) return command.run(ctx);
  const notes = new LeaseNotes(ctx.configDir);
  await notes.worked(target, ctx.rt.now());
  try {
    return await command.run(ctx);
  } finally {
    await notes.worked(target, ctx.rt.now());
  }
}
