/**
 * Defaults and names that the CLI shares with the Grow Codes Platform API.
 * Change hostnames only here.
 */

/** Default Platform API origin (serves `/api/v1/platform/*`). */
export const DEFAULT_API_URL = 'https://api.grow.codes';

/** Default public Grow MCP endpoint (streamable HTTP). */
export const DEFAULT_MCP_URL = 'https://mcp.grow.codes/mcp';

/** Versioned prefix of the Platform API. */
export const PLATFORM_API_BASE_PATH = '/api/v1/platform';

/** Public OAuth client id the CLI uses for the device authorization grant. */
export const CLI_OAUTH_CLIENT_ID = 'growcodes-cli';

/** Name of the MCP server entry written into harness configs. */
export const MCP_SERVER_NAME = 'grow';

/** Service name used for OS keychain entries. */
export const KEYCHAIN_SERVICE = 'growcodes-cli';

/** npm package name (used by `update`). */
export const NPM_PACKAGE_NAME = '@grow-codes/cli';

/** Default npm registry for the update check. */
export const DEFAULT_NPM_REGISTRY = 'https://registry.npmjs.org';

/** Environment variables the CLI reads. */
export const ENV = {
  apiUrl: 'GROWCODES_API_URL',
  mcpUrl: 'GROWCODES_MCP_URL',
  project: 'GROWCODES_PROJECT',
  token: 'GROWCODES_TOKEN',
  configDir: 'GROWCODES_CONFIG_DIR',
  tokenStore: 'GROWCODES_TOKEN_STORE',
  npmRegistry: 'GROWCODES_NPM_REGISTRY',
  noBrowser: 'GROWCODES_NO_BROWSER',
} as const;

/** OAuth scopes the CLI asks for at login (the user can narrow them on consent). */
export const CLI_DEFAULT_SCOPES = [
  'projects:read',
  'projects:write',
  'features:read',
  'features:write',
  'planning:read',
  'services:read',
  'stack:lifecycle',
  'workflows:read',
  'workflows:run',
  'nodes:claim',
  'workspace:read',
  'workspace:write',
  'workspace:exec',
] as const;

/** Token prefixes accepted by `login --token-stdin`. */
export const ACCEPTED_PERSONAL_TOKEN_PREFIXES = [
  'grow_hpt_',
  'grow_upk_',
] as const;

/** Device-code grant type (RFC 8628). */
export const DEVICE_CODE_GRANT_TYPE =
  'urn:ietf:params:oauth:grant-type:device_code';

/** Refresh access tokens this many seconds before they expire. */
export const ACCESS_TOKEN_REFRESH_SKEW_SECONDS = 120;

/** Workspace file limit enforced by the Platform API (bytes). */
export const WORKSPACE_FILE_MAX_BYTES = 2 * 1024 * 1024;

/** Logo upload limit enforced by the Platform API (bytes). */
export const LOGO_MAX_BYTES = 2 * 1024 * 1024;

/** Longest memory of a feature (characters). */
export const FEATURE_MEMORY_MAX_LENGTH = 20_000;

/** Longest comment on a feature (characters). */
export const FEATURE_COMMENT_MAX_LENGTH = 10_000;

/** Most comments of one page. */
export const FEATURE_COMMENT_PAGE_MAX = 100;

/** Maximum exec timeout accepted by the Platform API (seconds). */
export const EXEC_TIMEOUT_MAX_SECONDS = 600;

/** Longest run of a sandbox command (seconds); the server lowers a longer timeout. */
export const SANDBOX_EXEC_MAX_SECONDS = 280;

/** Response header that names one request in the logs of Grow Codes. */
export const TRACE_ID_HEADER = 'x-trace-id';
