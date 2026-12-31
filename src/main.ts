/**
 * Entry point: resolves the command, builds the context and maps errors to
 * exit codes. `main()` never throws.
 */
import {
  GLOBAL_FLAGS,
  flagBool,
  flagString,
  leadingWords,
  parseArgs,
} from './args.js';
import {
  COMMANDS,
  commandHelp,
  generalHelp,
  groupHelp,
  resolveCommand,
} from './commands/index.js';
import type { CommandContext, SettingSource } from './commands/types.js';
import { ConfigStore } from './config-store.js';
import { DEFAULT_API_URL, DEFAULT_MCP_URL, ENV } from './constants.js';
import { CliError, EXIT_CODES, usageError } from './errors.js';
import { ApiClient, normalizeApiUrl } from './http.js';
import { runNotingWork } from './life-signal/work.js';
import { createOutput, formatError } from './output.js';
import { cliConfigDir } from './paths.js';
import { createNodeRuntime, type Runtime } from './runtime.js';
import { AuthSession } from './session.js';
import { TokenStore } from './token-store.js';
import { VERSION } from './version.js';

export { COMMANDS };

/**
 * Runs the CLI.
 *
 * @param argv - Arguments without node and script path.
 * @param runtime - Injected runtime (tests); defaults to the real process.
 * @returns Process exit code.
 */
export async function main(
  argv: readonly string[],
  runtime?: Runtime,
): Promise<number> {
  const rt = runtime ?? createNodeRuntime();
  const wantsJson = argv.includes('--json');
  try {
    return await dispatch(argv, rt);
  } catch (error) {
    rt.io.stderr.write(`${formatError(error, wantsJson)}\n`);
    return error instanceof CliError ? error.exitCode : EXIT_CODES.remote;
  }
}

/**
 * Resolves and runs one command.
 *
 * @param argv - Arguments.
 * @param rt - Runtime.
 */
async function dispatch(argv: readonly string[], rt: Runtime): Promise<number> {
  const words = leadingWords(argv, 2);
  if (words[0] === 'help') {
    const target = resolveCommand(leadingWords(argv, 3).slice(1));
    rt.io.stdout.write(
      `${target.command ? commandHelp(target.command) : target.group ? groupHelp(target.group) : generalHelp()}\n`,
    );
    return EXIT_CODES.ok;
  }
  const { command, group } = resolveCommand(words);
  if (!command) {
    const globals = parseArgs(argv, GLOBAL_FLAGS);
    if (flagBool(globals.flags, 'version')) {
      rt.io.stdout.write(`${VERSION}\n`);
      return EXIT_CODES.ok;
    }
    if (group) {
      rt.io.stdout.write(`${groupHelp(group)}\n`);
      return flagBool(globals.flags, 'help') ? EXIT_CODES.ok : EXIT_CODES.usage;
    }
    if (words.length === 0) {
      rt.io.stdout.write(`${generalHelp()}\n`);
      return flagBool(globals.flags, 'help') ? EXIT_CODES.ok : EXIT_CODES.usage;
    }
    throw usageError(
      `Unknown command "${words[0]}". Run \`growcodes --help\`.`,
    );
  }

  const args = parseArgs(argv, { ...GLOBAL_FLAGS, ...(command.flags ?? {}) });
  if (flagBool(args.flags, 'help')) {
    rt.io.stdout.write(`${commandHelp(command)}\n`);
    return EXIT_CODES.ok;
  }
  args.positionals = args.positionals.slice(command.path.length);
  if (args.positionals.length > (command.maxArgs ?? 0)) {
    throw usageError(
      `Unexpected argument "${args.positionals[command.maxArgs ?? 0]}". Usage: growcodes ${command.usage}`,
    );
  }
  if (args.rest.length && !command.allowRest)
    throw usageError('This command does not take arguments after --');

  const configDir = cliConfigDir(rt);
  const config = new ConfigStore(configDir);
  const saved = await config.load();
  const api = resolveSetting(
    flagString(args.flags, 'api-url'),
    rt.env[ENV.apiUrl],
    saved.apiUrl,
    DEFAULT_API_URL,
  );
  const mcp = resolveSetting(
    flagString(args.flags, 'mcp-url'),
    rt.env[ENV.mcpUrl],
    saved.mcpUrl,
    DEFAULT_MCP_URL,
  );
  const apiUrl = normalizeApiUrl(api.value);
  const mcpUrl = mcp.value;
  const tokens = new TokenStore(rt, configDir);
  const session = new AuthSession(rt, apiUrl, tokens, config);
  let client: ApiClient | null = null;
  const ctx: CommandContext = {
    rt,
    args,
    out: createOutput(rt.io.stdout, rt.io.stderr, flagBool(args.flags, 'json')),
    apiUrl,
    mcpUrl,
    urlSources: { apiUrl: api.source, mcpUrl: mcp.source },
    configDir,
    config,
    tokens,
    session,
    api: () => (client ??= new ApiClient(apiUrl, rt.fetch, session)),
    async projectId() {
      const id =
        flagString(args.flags, 'project') ??
        rt.env[ENV.project] ??
        (await config.load()).defaultProjectId;
      if (!id)
        throw usageError(
          'No project selected. Pass --project <id> or run `growcodes use <id>`.',
        );
      if (!/^[A-Za-z0-9-]{1,64}$/.test(id))
        throw usageError('Invalid project id');
      return id;
    },
  };
  const code = await runNotingWork(ctx, command);
  return typeof code === 'number' ? code : EXIT_CODES.ok;
}

/**
 * Picks a setting from the first place that has it: flag, environment,
 * config.json, built-in default.
 *
 * @param flag - Command-line value.
 * @param env - Environment value.
 * @param saved - Value saved in config.json.
 * @param fallback - Built-in default.
 */
export function resolveSetting(
  flag: string | undefined,
  env: string | undefined,
  saved: string | undefined,
  fallback: string,
): { value: string; source: SettingSource } {
  if (flag !== undefined) return { value: flag, source: 'flag' };
  if (env) return { value: env, source: 'env' };
  if (saved) return { value: saved, source: 'config' };
  return { value: fallback, source: 'default' };
}
