/**
 * `growcodes setup`: points the CLI at a Grow environment and connects the
 * AI apps on this machine in one step. It saves the API and MCP URLs, runs
 * `connect` for each app (MCP entry + skills pack), then `doctor`. It always
 * shows the planned changes first and applies them only after a yes
 * (`--yes`, or an answer on the terminal).
 */
import { createInterface } from 'node:readline';
import { flagBool, flagString, type FlagSpec } from '../args.js';
import {
  SETUP_CLIENTS,
  inspectApps,
  type AppStatus,
  type SetupClient,
} from '../connect/apps.js';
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
  type ConnectMode,
  type ConnectOptions,
  type ConnectReport,
} from '../connect/harnesses.js';
import { locatePack, type SkillsPack } from '../connect/skills-pack.js';
import { CliError, EXIT_CODES, usageError } from '../errors.js';
import { normalizeMcpUrl } from '../mcp-proxy.js';
import type { HarnessPaths } from '../paths.js';
import type { Runtime } from '../runtime.js';
import { harnessPathsFor, renderConnectReport } from './connect.js';
import { renderDoctor, runDoctor, type DoctorReport } from './doctor.js';
import type { CommandContext, CommandDef } from './types.js';

/** Value of `--client`. */
export type ClientChoice = SetupClient | 'auto';

/** One config.json change. */
export interface SetupConfigChange {
  key: 'apiUrl' | 'mcpUrl';
  from: string | null;
  to: string;
}

/** Planned (or applied) setup. */
export interface SetupPlan {
  apiUrl: string;
  mcpUrl: string;
  mode: ConnectMode;
  client: ClientChoice;
  /** Apps that will be (or were) connected. */
  clients: SetupClient[];
  /** What was found on this machine. */
  detected: AppStatus[];
  config: { file: string; changes: SetupConfigChange[] };
  connect: ConnectReport[];
}

/** `growcodes setup --json` output. */
export interface SetupResult extends SetupPlan {
  /**
   * planned: dry run; confirmation_required: needs --yes; cancelled: the user
   * said no; ready: applied and doctor passed; needs_attention: applied, doctor
   * found a failure.
   */
  status:
    | 'planned'
    | 'confirmation_required'
    | 'cancelled'
    | 'ready'
    | 'needs_attention';
  dryRun: boolean;
  applied: boolean;
  doctor: DoctorReport | null;
  nextSteps: string[];
}

/** Connector per app. */
const CONNECTORS: Record<
  SetupClient,
  (
    rt: Runtime,
    paths: HarnessPaths,
    opts: ConnectOptions,
    pack: SkillsPack | null,
  ) => Promise<ConnectReport>
> = {
  claude: connectClaude,
  codex: connectCodex,
  antigravity: connectAntigravity,
  opencode: connectOpenCode,
  copilot: connectCopilot,
  windsurf: connectWindsurf,
  pi: connectPi,
  kilo: connectKilo,
  cline: connectCline,
  roo: connectRoo,
};

/**
 * Parses `--client` (default auto).
 *
 * @param value - Raw flag value.
 */
export function parseClientChoice(value: string | undefined): ClientChoice {
  const choice = (value ?? 'auto').trim().toLowerCase();
  if (
    choice === 'auto' ||
    (SETUP_CLIENTS as readonly string[]).includes(choice)
  )
    return choice as ClientChoice;
  throw usageError(
    `--client must be one of: ${[...SETUP_CLIENTS, 'auto'].join(', ')}`,
  );
}

/**
 * Parses `--mode` (default remote: the app signs in to the MCP server with
 * OAuth itself, like the connection it already has).
 *
 * @param value - Raw flag value.
 */
export function parseSetupMode(value: string | undefined): ConnectMode {
  const mode = value ?? 'remote';
  if (mode !== 'proxy' && mode !== 'remote')
    throw usageError('--mode must be remote or proxy');
  return mode;
}

/**
 * Apps to connect for a `--client` choice.
 *
 * @param choice - `--client`.
 * @param detected - Apps found on this machine.
 */
export function selectClients(
  choice: ClientChoice,
  detected: AppStatus[],
): SetupClient[] {
  if (choice !== 'auto') return [choice];
  const found = detected.filter((app) => app.detected).map((app) => app.client);
  if (found.length === 0)
    throw new CliError(
      `No supported AI app configuration found on this machine. Pass --client with one of: ${SETUP_CLIENTS.join(', ')}.`,
      'no_client_detected',
      EXIT_CODES.usage,
    );
  return found;
}

/**
 * Next steps to show after setup.
 *
 * @param plan - Plan.
 * @param doctor - Doctor report (null when not applied).
 */
export function nextSteps(
  plan: SetupPlan,
  doctor: DoctorReport | null,
): string[] {
  const names: Record<SetupClient, string> = {
    claude:
      'Claude (quit and reopen Claude Desktop; start a new Claude Code session)',
    codex: 'Codex (start a new session)',
    antigravity:
      'Antigravity (quit and reopen it; if it asks, click Authenticate next to grow in Plugins → Installed → MCP Servers)',
    opencode:
      'OpenCode (start a new session; run `opencode mcp auth grow` in remote mode)',
    copilot:
      'GitHub Copilot (start a new Copilot CLI session or reload VS Code)',
    windsurf: 'Windsurf (quit and reopen Windsurf)',
    pi: 'Pi (start a new session; ensure `pi-mcp-adapter` is installed)',
    kilo: 'Kilo (start a new session)',
    cline: 'Cline (reload VS Code or reopen the Cline panel)',
    roo: 'Roo Code (reload VS Code or reopen the Roo Code panel)',
  };
  const steps = plan.clients.map(
    (client) => `Restart ${names[client]} so it loads the Grow skills.`,
  );
  if (plan.mode === 'remote')
    steps.push(
      'Sign in to Grow from the app when it asks (OAuth) if it is not connected yet.',
    );
  if (doctor && !doctor.loggedIn)
    steps.push(
      'Optional: run `growcodes login` to use growcodes project commands in a terminal.',
    );
  steps.push('Check with `growcodes doctor`.');
  return steps;
}

/**
 * Plain-text setup plan or result.
 *
 * @param result - Result.
 */
export function renderSetup(result: SetupResult): string {
  const title = {
    planned: 'Grow Codes setup (dry run, nothing changed)',
    confirmation_required: 'Grow Codes setup plan (nothing changed yet)',
    cancelled: 'Grow Codes setup cancelled (nothing changed)',
    ready: 'Grow Codes setup done',
    needs_attention: 'Grow Codes setup applied; doctor found a problem',
  }[result.status];
  const found = result.detected
    .filter((app) => app.detected)
    .map((app) => app.client);
  const lines = [
    title,
    `  API     ${result.apiUrl}`,
    `  MCP     ${result.mcpUrl}`,
    `  Apps    ${result.clients.join(', ')}${result.client === 'auto' ? ` (found: ${found.join(', ') || 'none'})` : ''}`,
    `  Mode    ${result.mode}`,
    `  Config  ${result.config.file}`,
    ...result.config.changes.map(
      (c) => `            ${c.key}: ${c.from ?? '(not set)'} -> ${c.to}`,
    ),
    '',
    ...result.connect.map(renderConnectReport),
  ];
  if (result.doctor) lines.push('', renderDoctor(result.doctor));
  if (result.status !== 'cancelled' && result.nextSteps.length)
    lines.push('', 'Next:', ...result.nextSteps.map((step) => `  - ${step}`));
  return lines.join('\n');
}

/**
 * Asks a yes/no question on the terminal.
 *
 * @param rt - Runtime.
 * @param question - Question text.
 */
export async function askYesNo(
  rt: Runtime,
  question: string,
): Promise<boolean> {
  rt.io.stderr.write(question);
  const rl = createInterface({ input: rt.io.stdin, terminal: false });
  try {
    const answer = await new Promise<string>((resolve) => {
      rl.once('line', resolve);
      rl.once('close', () => resolve(''));
    });
    return /^\s*y(es)?\s*$/i.test(answer);
  } finally {
    rl.close();
  }
}

/** Setup flags. */
const SETUP_FLAGS: FlagSpec = {
  client: {
    type: 'string',
    description: `${SETUP_CLIENTS.join(', ')}, or auto (default: every app found by its config folder)`,
  },
  mode: {
    type: 'string',
    description:
      'remote (default: the app signs in to the MCP server with OAuth) or proxy (stdio `growcodes mcp` with your CLI login)',
  },
  yes: {
    type: 'boolean',
    alias: 'y',
    description: 'Apply without asking',
  },
  'dry-run': {
    type: 'boolean',
    description: 'Show the plan and change nothing',
  },
};

/**
 * Runs setup.
 *
 * @param ctx - Command context.
 */
async function runSetup(ctx: CommandContext): Promise<number> {
  const client = parseClientChoice(flagString(ctx.args.flags, 'client'));
  const mode = parseSetupMode(flagString(ctx.args.flags, 'mode'));
  const dryRun = flagBool(ctx.args.flags, 'dry-run');
  const apiUrl = ctx.apiUrl;
  const mcpUrl = normalizeMcpUrl(ctx.mcpUrl);
  const paths = await harnessPathsFor(ctx.rt);
  const detected = await inspectApps(ctx.rt, paths);
  const clients = selectClients(client, detected);
  const pack = await locatePack(ctx.rt.packageRoot);
  const saved = await ctx.config.load();
  const changes: SetupConfigChange[] = [];
  if (saved.apiUrl !== apiUrl)
    changes.push({ key: 'apiUrl', from: saved.apiUrl ?? null, to: apiUrl });
  if (saved.mcpUrl !== mcpUrl)
    changes.push({ key: 'mcpUrl', from: saved.mcpUrl ?? null, to: mcpUrl });

  const options = (apply: boolean): ConnectOptions => ({
    mode,
    dryRun: !apply,
    skills: true,
    claudeCode: true,
    force: false,
    apiUrl,
    mcpUrl,
  });
  const connectAll = async (apply: boolean): Promise<ConnectReport[]> => {
    const reports: ConnectReport[] = [];
    for (const app of clients)
      reports.push(await CONNECTORS[app](ctx.rt, paths, options(apply), pack));
    return reports;
  };

  const plan: SetupPlan = {
    apiUrl,
    mcpUrl,
    mode,
    client,
    clients,
    detected,
    config: { file: ctx.config.file, changes },
    connect: await connectAll(false),
  };
  /** Prints a result. */
  const show = (result: SetupResult): void =>
    ctx.out.result(result, (value) => renderSetup(value as SetupResult));
  const pending = (status: SetupResult['status']): SetupResult => ({
    status,
    dryRun,
    applied: false,
    ...plan,
    doctor: null,
    nextSteps: status === 'cancelled' ? [] : nextSteps(plan, null),
  });

  if (dryRun) {
    show(pending('planned'));
    return EXIT_CODES.ok;
  }
  if (!flagBool(ctx.args.flags, 'yes')) {
    if (!ctx.rt.io.stdinIsTTY) {
      show(pending('confirmation_required'));
      throw new CliError(
        'Setup changes files, so it needs a yes. Nothing was changed. Review the plan above, then run the same command with --yes.',
        'confirmation_required',
        EXIT_CODES.usage,
      );
    }
    ctx.rt.io.stderr.write(
      `${renderSetup(pending('confirmation_required'))}\n\n`,
    );
    if (!(await askYesNo(ctx.rt, 'Apply these changes? [y/N] '))) {
      show(pending('cancelled'));
      return EXIT_CODES.remote;
    }
  }

  await ctx.config.update((config) => {
    config.apiUrl = apiUrl;
    config.mcpUrl = mcpUrl;
  });
  const applied: SetupPlan = { ...plan, connect: await connectAll(true) };
  const doctor = await runDoctor(ctx);
  const result: SetupResult = {
    status: doctor.ok ? 'ready' : 'needs_attention',
    dryRun: false,
    applied: true,
    ...applied,
    detected: await inspectApps(ctx.rt, paths),
    doctor,
    nextSteps: nextSteps(applied, doctor),
  };
  show(result);
  return doctor.ok ? EXIT_CODES.ok : EXIT_CODES.remote;
}

/** Setup command. */
export const setupCommands: CommandDef[] = [
  {
    path: ['setup'],
    summary:
      'Set up the CLI for a Grow environment and connect your AI apps (MCP + skills), then run doctor',
    usage:
      'setup [--api-url <url>] [--mcp-url <url>] [--client <app>|auto] [--yes] [--dry-run] [--json]',
    flags: SETUP_FLAGS,
    details: [
      'Saves --api-url and --mcp-url in config.json, runs `growcodes connect` for each app',
      '(--client auto = every app whose config folder exists), then `growcodes doctor`.',
      'It shows the planned changes first and asks before applying them; --yes applies without',
      'asking. Without --yes and without a terminal it prints the plan and exits 2.',
      'Exit codes: 0 done (or dry run), 1 doctor found a failure or you said no, 2 usage error or',
      'confirmation needed.',
    ].join('\n'),
    async run(ctx) {
      return runSetup(ctx);
    },
  },
];
