/**
 * Command framework types.
 */
import type { FlagSpec, ParsedArgs } from '../args.js';
import type { ConfigStore } from '../config-store.js';
import type { ApiClient } from '../http.js';
import type { Output } from '../output.js';
import type { Runtime } from '../runtime.js';
import type { AuthSession } from '../session.js';
import type { TokenStore } from '../token-store.js';

/** Where a setting such as the API URL came from. */
export type SettingSource = 'flag' | 'env' | 'config' | 'default';

/** Everything a command handler receives. */
export interface CommandContext {
  rt: Runtime;
  args: ParsedArgs;
  out: Output;
  apiUrl: string;
  mcpUrl: string;
  /** Where `apiUrl` and `mcpUrl` came from. */
  urlSources: { apiUrl: SettingSource; mcpUrl: SettingSource };
  configDir: string;
  config: ConfigStore;
  tokens: TokenStore;
  session: AuthSession;
  /** Authenticated Platform API client. */
  api(): ApiClient;
  /** Project from --project, GROWCODES_PROJECT or `growcodes use`. */
  projectId(): Promise<string>;
}

/** One CLI command. */
export interface CommandDef {
  /** Words that select the command, e.g. `['stack', 'start']`. */
  path: string[];
  summary: string;
  /** Usage line after `growcodes`. */
  usage: string;
  flags?: FlagSpec;
  /** Maximum positional arguments after the command words (default 0). */
  maxArgs?: number;
  /** Whether arguments after a bare `--` are allowed. */
  allowRest?: boolean;
  /** Extra help text. */
  details?: string;
  /**
   * Runs the command.
   *
   * @param ctx - Command context.
   * @returns Exit code (default 0).
   */
  run(ctx: CommandContext): Promise<number | void>;
}
