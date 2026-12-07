/**
 * `growcodes config show|set|unset`: persistent non-secret settings.
 */
import { usageError } from '../errors.js';
import { normalizeApiUrl } from '../http.js';
import { normalizeMcpUrl } from '../mcp-proxy.js';
import { requireArg } from './helpers.js';
import type { CommandDef } from './types.js';

/** Settable keys and their config field + validator. */
export const CONFIG_KEYS = {
  'api-url': { field: 'apiUrl', validate: normalizeApiUrl },
  'mcp-url': { field: 'mcpUrl', validate: normalizeMcpUrl },
  project: {
    field: 'defaultProjectId',
    validate: (value: string): string => {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(value))
        throw usageError('Invalid project id');
      return value;
    },
  },
} as const;

/** Config key name. */
type ConfigKey = keyof typeof CONFIG_KEYS;

/**
 * Validates a key name.
 *
 * @param key - Raw key.
 */
function configKey(key: string): ConfigKey {
  if (!(key in CONFIG_KEYS))
    throw usageError(
      `Unknown key ${key}; use ${Object.keys(CONFIG_KEYS).join(', ')}`,
    );
  return key as ConfigKey;
}

/** Config commands. */
export const configCommands: CommandDef[] = [
  {
    path: ['config', 'show'],
    summary: 'Show settings in effect (never tokens)',
    usage: 'config show',
    async run(ctx) {
      const config = await ctx.config.load();
      ctx.out.result({
        apiUrl: ctx.apiUrl,
        mcpUrl: ctx.mcpUrl,
        defaultProjectId: config.defaultProjectId ?? null,
        configDir: ctx.configDir,
        credential: config.credentials?.[ctx.apiUrl] ?? null,
      });
    },
  },
  {
    path: ['config', 'set'],
    summary: 'Save a setting (api-url, mcp-url, project)',
    usage: 'config set <key> <value>',
    maxArgs: 2,
    async run(ctx) {
      const key = configKey(requireArg(ctx, 0, 'key'));
      const value = CONFIG_KEYS[key].validate(requireArg(ctx, 1, 'value'));
      await ctx.config.update((config) => {
        (config as Record<string, unknown>)[CONFIG_KEYS[key].field] = value;
      });
      ctx.out.result({ [key]: value }, () => `${key} = ${value}`);
    },
  },
  {
    path: ['config', 'unset'],
    summary: 'Remove a saved setting',
    usage: 'config unset <key>',
    maxArgs: 1,
    async run(ctx) {
      const key = configKey(requireArg(ctx, 0, 'key'));
      await ctx.config.update((config) => {
        delete (config as Record<string, unknown>)[CONFIG_KEYS[key].field];
      });
      ctx.out.result({ [key]: null }, () => `${key} unset`);
    },
  },
];
