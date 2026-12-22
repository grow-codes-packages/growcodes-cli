/**
 * `growcodes connect <harness>`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { flagBool, flagString } from '../args.js';
import {
  connectAntigravity,
  connectClaude,
  connectCline,
  connectCodex,
  connectCopilot,
  connectKilo,
  connectOpenCode,
  connectPi,
  connectRoo,
  connectWindsurf,
  type ConnectHarness,
  type ConnectMode,
  type ConnectOptions,
  type ConnectReport,
} from '../connect/harnesses.js';
import { locatePack } from '../connect/skills-pack.js';
import { usageError } from '../errors.js';
import { normalizeMcpUrl } from '../mcp-proxy.js';
import { harnessPaths, type HarnessPaths } from '../paths.js';
import type { Runtime } from '../runtime.js';
import type { FlagSpec } from '../args.js';
import type { CommandContext, CommandDef } from './types.js';

/**
 * Finds the Microsoft Store Claude Desktop roaming folder, if installed.
 *
 * @param rt - Runtime.
 */
export async function findClaudeMsixRoaming(
  rt: Runtime,
): Promise<string | null> {
  if (rt.platform !== 'win32' || !rt.env.LOCALAPPDATA) return null;
  const packages = path.win32.join(rt.env.LOCALAPPDATA, 'Packages');
  try {
    for (const name of await fs.readdir(packages)) {
      if (!name.startsWith('Claude_')) continue;
      const roaming = path.win32.join(packages, name, 'LocalCache', 'Roaming');
      try {
        await fs.access(path.win32.join(roaming, 'Claude'));
        return roaming;
      } catch {
        // not this one
      }
    }
  } catch {
    // no Packages folder
  }
  return null;
}

/**
 * Harness paths for this machine.
 *
 * @param rt - Runtime.
 */
export async function harnessPathsFor(rt: Runtime): Promise<HarnessPaths> {
  return harnessPaths(rt, await findClaudeMsixRoaming(rt));
}

/**
 * Renders a connect report as text.
 *
 * @param report - Report.
 */
export function renderConnectReport(report: ConnectReport): string {
  const head = `${report.dryRun ? '[dry run] ' : ''}Connected ${report.harness} (${report.mode})${report.packVersion ? `, skills pack v${report.packVersion}` : ''}`;
  const lines = report.actions.map((a) => {
    const label = {
      write: 'wrote',
      copy: 'installed',
      run: 'ran',
      skip: 'skipped',
      hint: 'note',
    }[a.action];
    return `  ${label.padEnd(9)} ${a.detail}${a.target ? `\n            ${a.target}` : ''}`;
  });
  return [head, ...lines].join('\n');
}

/** Flags shared by all connect commands. */
const CONNECT_FLAGS: FlagSpec = {
  mode: {
    type: 'string',
    description:
      'proxy (default: stdio `growcodes mcp` with your CLI login) or remote (harness signs in with OAuth)',
  },
  'dry-run': {
    type: 'boolean',
    description: 'Show what would change without writing',
  },
  skills: {
    type: 'boolean',
    description:
      'Install the Grow skills pack (default on; --no-skills to skip)',
  },
  command: {
    type: 'string',
    description:
      'Command the harness runs for the proxy (default: this node + CLI script)',
  },
  'config-path': {
    type: 'string',
    description: "Path of the harness's MCP config file",
  },
  'skills-dir': {
    type: 'string',
    description: 'Use a skills pack directory instead of the bundled one',
  },
  force: {
    type: 'boolean',
    description: 'Write configs even if the harness looks absent',
  },
};

/**
 * Builds connect options from flags.
 *
 * @param ctx - Command context.
 */
function connectOptions(ctx: CommandContext): ConnectOptions {
  const mode = (flagString(ctx.args.flags, 'mode') ?? 'proxy') as ConnectMode;
  if (!['proxy', 'remote'].includes(mode))
    throw usageError('--mode must be proxy or remote');
  const command = flagString(ctx.args.flags, 'command');
  if (command !== undefined && !command.trim())
    throw usageError('--command must not be empty');
  const configPath = flagString(ctx.args.flags, 'config-path');
  return {
    mode,
    dryRun: flagBool(ctx.args.flags, 'dry-run'),
    skills: ctx.args.flags.skills !== false,
    command,
    configPath: configPath ? path.resolve(ctx.rt.cwd, configPath) : undefined,
    workspace: flagString(ctx.args.flags, 'workspace'),
    claudeCode: ctx.args.flags['claude-code'] !== false,
    force: flagBool(ctx.args.flags, 'force'),
    apiUrl: ctx.apiUrl,
    mcpUrl: normalizeMcpUrl(ctx.mcpUrl),
  };
}

/**
 * Creates one connect command.
 *
 * @param harness - Harness key.
 * @param summary - Help text.
 * @param extraFlags - Harness-specific flags.
 * @param connect - Connector.
 */
function connectCommand(
  harness: ConnectHarness,
  summary: string,
  extraFlags: FlagSpec,
  connect: typeof connectClaude,
): CommandDef {
  return {
    path: ['connect', harness],
    summary,
    usage: `connect ${harness} [--mode proxy|remote] [--dry-run] [--no-skills]`,
    flags: { ...CONNECT_FLAGS, ...extraFlags },
    async run(ctx) {
      const opts = connectOptions(ctx);
      const pack = await locatePack(
        ctx.rt.packageRoot,
        flagString(ctx.args.flags, 'skills-dir'),
      );
      const report = await connect(
        ctx.rt,
        await harnessPathsFor(ctx.rt),
        opts,
        pack,
      );
      ctx.out.result(report, (value) =>
        renderConnectReport(value as ConnectReport),
      );
      if (opts.mode === 'proxy' && !(await ctx.session.credential())) {
        ctx.out.info('Run `growcodes login` so the proxy can reach Grow.');
      }
    },
  };
}

/** Connect commands. */
export const connectCommands: CommandDef[] = [
  connectCommand(
    'claude',
    'Connect Claude Desktop and Claude Code (MCP + skills)',
    {
      'claude-code': {
        type: 'boolean',
        description:
          'Register with Claude Code via `claude mcp add-json` (default on)',
      },
    },
    connectClaude,
  ),
  connectCommand(
    'codex',
    'Connect Codex (~/.codex/config.toml, skills, AGENTS.md)',
    {},
    connectCodex,
  ),
  connectCommand(
    'antigravity',
    'Connect Antigravity (~/.gemini/config: mcp_config.json, skills, rules)',
    {
      workspace: {
        type: 'string',
        description:
          'Also install the Grow skills and rules into <dir>/.agents',
      },
    },
    connectAntigravity,
  ),
  connectCommand(
    'opencode',
    'Connect OpenCode (opencode.json + Agent Skills)',
    {},
    connectOpenCode,
  ),
  connectCommand(
    'copilot',
    'Connect GitHub Copilot CLI and VS Code (~/.copilot/mcp-config.json, skills)',
    {},
    connectCopilot,
  ),
  connectCommand(
    'windsurf',
    'Connect Windsurf (~/.codeium/windsurf: mcp_config.json, skills)',
    {},
    connectWindsurf,
  ),
  connectCommand(
    'pi',
    'Connect Pi (~/.pi/agent: mcp.json, skills)',
    {},
    connectPi,
  ),
  connectCommand(
    'kilo',
    'Connect Kilo (kilo.json + Agent Skills)',
    {},
    connectKilo,
  ),
  connectCommand(
    'cline',
    'Connect Cline (cline_mcp_settings.json + ~/.cline/skills)',
    {},
    connectCline,
  ),
  connectCommand(
    'roo',
    'Connect Roo Code (mcp_settings.json + ~/.roo/skills)',
    {},
    connectRoo,
  ),
];
