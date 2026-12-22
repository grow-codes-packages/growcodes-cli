/**
 * Reasoning effort of the agents `growcodes listen` starts. Grow says per job
 * which effort the project owner asked for (`requestedEffort`); this module
 * turns it into a value from a fixed list, fits it to what the local agent
 * supports, and builds the command-line flag.
 *
 * Text from the server never reaches a command line: only the constants in
 * {@link EFFORT_LEVELS} do (Windows `.cmd` shims run through a shell).
 */

/** Effort levels that can be passed to an agent, lowest first. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** One effort level. */
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/** Levels every reasoning model and agent version knows. */
export const BASIC_EFFORT_LEVELS: readonly EffortLevel[] = [
  'low',
  'medium',
  'high',
];

/** Effort values Grow may send, and the level each one stands for. */
const REQUESTED_EFFORTS: ReadonlyMap<unknown, EffortLevel> = new Map<
  unknown,
  EffortLevel
>([
  ['none', 'low'],
  ['minimal', 'low'],
  ['low', 'low'],
  ['medium', 'medium'],
  ['high', 'high'],
  ['xhigh', 'xhigh'],
  ['max', 'max'],
  ['ultra', 'max'],
]);

/**
 * Level for an effort Grow asked for. Anything that is not exactly a known
 * value gives null: the agent then starts without an effort flag.
 *
 * @param value - `requestedEffort` of the instructions (untrusted).
 */
export function mapRequestedEffort(value: unknown): EffortLevel | null {
  return REQUESTED_EFFORTS.get(value) ?? null;
}

/**
 * Fits a level to the supported ones: the same level, else the next lower
 * one, else the lowest supported. Null when nothing is supported.
 *
 * @param effort - Wanted level.
 * @param supported - Levels the agent or model supports.
 */
export function fitEffort(
  effort: EffortLevel,
  supported: readonly EffortLevel[],
): EffortLevel | null {
  const levels = EFFORT_LEVELS.filter((level) => supported.includes(level));
  const wanted = EFFORT_LEVELS.indexOf(effort);
  return (
    levels.filter((level) => EFFORT_LEVELS.indexOf(level) <= wanted).at(-1) ??
    levels[0] ??
    null
  );
}

/** Built-in agents supported by effort helpers. */
export type EffortAgent =
  'codex' | 'claude' | 'opencode' | 'pi' | 'copilot' | 'kilo';

/**
 * Command-line arguments that set the effort.
 *
 * @param agent - Built-in agent kind.
 * @param effort - Level.
 */
export function effortArgs(agent: EffortAgent, effort: EffortLevel): string[] {
  switch (agent) {
    case 'codex':
      return ['-c', `model_reasoning_effort='${effort}'`];
    case 'claude':
      return ['--effort', effort];
    case 'opencode':
    case 'kilo':
      return ['--variant', effort];
    case 'pi':
      return ['--thinking', effort];
    case 'copilot':
      return [];
  }
}

/**
 * Whether the user's own `--agent-args` choose an effort.
 *
 * @param agent - Built-in agent kind.
 * @param args - Parsed `--agent-args`.
 */
export function argsSetEffort(
  agent: EffortAgent,
  args: readonly string[] | undefined,
): boolean {
  if (!args?.length) return false;
  switch (agent) {
    case 'codex': {
      const pattern = /(^|[^\w])model_reasoning_effort["']?\s*=/;
      // `-cmodel_reasoning_effort=x`: the short flag may be glued to its value.
      return args.some((arg) => pattern.test(arg.replace(/^-c(?=\w)/, '')));
    }
    case 'claude': {
      const pattern =
        /^--effort(=|$)|\beffortLevel\b|\bCLAUDE_CODE_EFFORT_LEVEL\b/;
      return args.some((arg) => pattern.test(arg));
    }
    case 'opencode':
    case 'kilo':
      return args.some((arg) => /^--variant(=|$)/.test(arg));
    case 'pi':
      return args.some((arg) => /^--thinking(=|$)/.test(arg));
    case 'copilot':
      return false;
  }
}

/**
 * Levels `claude --effort` accepts, read from `claude --help`. Empty when this
 * version has no `--effort` (an unknown flag makes Claude Code exit).
 *
 * @param help - Output of `claude --help`.
 */
export function claudeEffortLevels(help: string): EffortLevel[] {
  const at = help.search(/(^|\s)--effort(?![\w-])/m);
  if (at < 0) return [];
  // The option's own text ends where the next option starts.
  const [text] = help
    .slice(at)
    .trimStart()
    .slice(2)
    .split(/\n\s*-/);
  const words = new Set(text.match(/[a-z]+/g));
  const levels = EFFORT_LEVELS.filter((level) => words.has(level));
  return levels.length ? levels : [...BASIC_EFFORT_LEVELS];
}

/**
 * Model `codex exec` will use, as far as it can be known without starting it:
 * `--model`, else the user's `--agent-args`, else the top-level `model` of
 * Codex's config file. Null when unknown.
 *
 * @param options - `--model`, parsed `--agent-args` and the config file text.
 */
export function codexModel(options: {
  model?: string;
  agentArgs?: readonly string[];
  config?: string | null;
}): string | null {
  if (options.model) return options.model;
  const args = options.agentArgs ?? [];
  let fromArgs: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    // A profile or a local provider brings its own model.
    if (/^(-p|--profile|--oss)/.test(arg)) return null;
    const flag =
      /^--model=(.+)$/.exec(arg) ??
      /^-m=?(.+)$/.exec(arg) ??
      /^(?:-c|--config=)?model\s*=\s*["']?([^"']+)["']?$/.exec(arg);
    if (flag) fromArgs = flag[1];
    else if (arg === '-m' || arg === '--model') fromArgs = args[++i] ?? null;
  }
  if (fromArgs) return fromArgs;
  // Top-level keys come before the first [table].
  const top = (options.config ?? '').split(/^\s*\[/m)[0];
  if (/^\s*profile\s*=/m.test(top)) return null;
  return /^\s*model\s*=\s*["']([^"']+)["']/m.exec(top)?.[1] ?? null;
}

/**
 * Levels that are safe to send for a Codex model. Codex sends the configured
 * effort as it is, and the API refuses a level the model does not have, so
 * the levels come from Codex's own model list (`codex debug models`):
 *
 * - a listed model: its levels;
 * - model unknown: the levels every listed model has;
 * - a model that is not listed, or no list: low, medium and high.
 *
 * @param catalog - Output of `codex debug models` (null when it failed).
 * @param model - Model, when known.
 */
export function codexEffortLevels(
  catalog: string | null,
  model: string | null,
): EffortLevel[] {
  const models = new Map<string, EffortLevel[]>();
  try {
    const parsed = JSON.parse(catalog ?? '') as {
      models?: Array<{
        slug?: string;
        supported_reasoning_levels?: Array<{ effort?: string }>;
      }>;
    };
    for (const entry of parsed.models ?? []) {
      const efforts = (entry.supported_reasoning_levels ?? []).map(
        (level) => level.effort,
      );
      if (entry.slug)
        models.set(
          entry.slug,
          EFFORT_LEVELS.filter((level) => efforts.includes(level)),
        );
    }
  } catch {
    // Not the expected JSON (older Codex): use the basic levels.
  }
  if (model) return models.get(model) ?? [...BASIC_EFFORT_LEVELS];
  if (models.size === 0) return [...BASIC_EFFORT_LEVELS];
  return EFFORT_LEVELS.filter((level) =>
    [...models.values()].every(
      (levels) => levels.length === 0 || levels.includes(level),
    ),
  );
}
