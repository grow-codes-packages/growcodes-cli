/**
 * Advertising Suite commands: inspect connected ad platforms, cross-platform
 * KPIs, granular breakdown metrics, pre-launch cost estimates, campaign drafts,
 * AI creatives, first-party attribution, and owner-approved launches.
 *
 * Spend-safety invariants:
 * - Campaign drafts ALWAYS default to `draft` / remote `PAUSED`.
 * - `growcodes ads launch` requires explicit confirmation (interactive TTY
 *   prompt or `--yes`) and submits a durable owner-approval request rather
 *   than activating live ad spend directly.
 * - Signed storage URLs, tokens, and upstream ad-platform secrets are always
 *   redacted or stripped before printing.
 */
import { stripVTControlCharacters } from 'node:util';
import { flagBool, flagNumber, flagString, type FlagSpec } from '../args.js';
import { CliError, EXIT_CODES, usageError } from '../errors.js';
import { renderPlain, renderTable } from '../output.js';
import { redactSecrets, redactValue } from '../redact.js';
import {
  FILE_FLAG,
  YES_FLAG,
  parseJson,
  readTextInput,
  requireArg,
  seg,
} from './helpers.js';
import { askYesNo } from './setup.js';
import type { CommandContext, CommandDef } from './types.js';

/** Valid breakdown dimensions for `growcodes ads metrics`. */
export const ADVERTISING_METRIC_DIMENSIONS = [
  'keyword',
  'search_term',
  'country',
  'region',
  'city',
  'device',
  'placement',
  'age_gender',
  'audience',
  'hour_of_day',
  'creative',
] as const;

/** Valid campaign objectives for cost estimates and drafts. */
export const ADVERTISING_OBJECTIVES = [
  'leads',
  'sales',
  'traffic',
  'awareness',
] as const;

/** Valid campaign status filters for `growcodes ads campaigns`. */
export const ADVERTISING_CAMPAIGN_STATUSES = [
  'draft',
  'pending_approval',
  'paused',
  'active',
  'archived',
] as const;

/** Valid draft sub-actions for `growcodes ads draft`. */
export const ADVERTISING_DRAFT_ACTIONS = [
  'create',
  'update',
  'preview',
] as const;

/** Valid creative asset kinds for `growcodes ads creative generate`. */
export const ADVERTISING_CREATIVE_KINDS = ['image', 'video', 'audio'] as const;

/** Valid aspect ratios for `growcodes ads creative generate`. */
export const ADVERTISING_ASPECT_RATIOS = [
  '1:1',
  '16:9',
  '9:16',
  '4:5',
] as const;

/** Valid actions for `growcodes ads launch`. */
export const ADVERTISING_LAUNCH_ACTIONS = [
  'launch',
  'activate',
  'budget_increase',
  'pause',
] as const;

/** Valid attribution models for `growcodes ads attribution`. */
export const ADVERTISING_ATTRIBUTION_MODELS = [
  'first_touch',
  'last_touch',
  'linear',
  'time_decay',
] as const;

/** Approval statuses that terminate `--wait` polling. */
export const TERMINAL_APPROVAL_STATUSES = new Set<string>([
  'approved',
  'executed',
  'rejected',
  'expired',
  'failed',
  'cancelled',
]);

/** Default polling interval (ms) for `growcodes ads approval --wait`. */
const APPROVAL_POLL_MS = 2_000;

/** Default wait timeout (seconds) for `growcodes ads approval --wait`. */
const DEFAULT_APPROVAL_TIMEOUT_SEC = 300;

/** Maximum wait timeout (seconds) for `growcodes ads approval --wait`. */
const MAX_APPROVAL_TIMEOUT_SEC = 3_600;

/** ISO calendar date pattern (`YYYY-MM-DD`). */
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Allowed field name pattern for `--fields`. */
const FIELD_NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;

/** Keys containing signed URLs that must be stripped from output. */
const SIGNED_URL_KEYS = new Set([
  'signedurl',
  'signed_url',
  'presignedurl',
  'presigned_url',
  'downloadurl',
  'download_url',
]);

/** Extra advertising-specific secret keys redacted alongside `redactValue`. */
const AD_SECRET_KEYS = new Set([
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'developer_token',
  'developertoken',
  'client_secret',
  'clientsecret',
  'api_key',
  'apikey',
  'webhook_secret',
  'webhooksecret',
  'oauth_token',
  'oauthtoken',
  'token',
  'secret',
  'password',
  'authorization',
]);

/** Matches signed R2/S3/GCS URLs containing signature query parameters. */
const SIGNED_URL_VALUE_RE =
  /https?:\/\/[^\s"'<>]+\?(?:[^\s"'<>]*&)?(?:X-Amz-Signature|X-Amz-Credential|Signature|GoogleAccessId|AWSAccessKeyId|sig|token)=[^\s"'<>]*/gi;

/** Common `--fields` flag declaration. */
const FIELDS_FLAG: FlagSpec = {
  fields: {
    type: 'string',
    description: 'Comma-separated fields to include in the output',
  },
};

/**
 * Returns the Platform API path prefix for advertising endpoints of the
 * selected project (`/api/v1/platform/projects/:projectId/advertising`).
 *
 * @param ctx - Command context.
 */
async function advertisingBase(ctx: CommandContext): Promise<string> {
  return `projects/${seg(await ctx.projectId())}/advertising`;
}

/**
 * Redacts signed URLs and secrets inside a string value.
 *
 * @param text - Raw string.
 */
function sanitizeString(text: string): string {
  return redactSecrets(
    text.replace(SIGNED_URL_VALUE_RE, '[redacted-signed-url]'),
  );
}

/**
 * Deeply redacts tokens, platform secrets, and signed storage URLs from any
 * advertising response payload before printing in `--json` or plain modes.
 *
 * @param value - Raw API response value.
 */
export function sanitizeAdvertisingValue(value: unknown): unknown {
  const redacted = redactValue(value);
  return stripAdvertisingSecrets(redacted);
}

/**
 * Recursive helper that strips signed URL keys and redacts advertising secrets.
 *
 * @param value - Partially redacted value.
 */
function stripAdvertisingSecrets(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeString(value);
  if (Array.isArray(value)) return value.map(stripAdvertisingSecrets);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const lower = key.toLowerCase();
      if (SIGNED_URL_KEYS.has(lower)) continue;
      if (
        (lower === 'url' || lower === 'mediaurl' || lower === 'media_url') &&
        typeof item === 'string' &&
        SIGNED_URL_VALUE_RE.test(item)
      ) {
        SIGNED_URL_VALUE_RE.lastIndex = 0;
        continue;
      }
      SIGNED_URL_VALUE_RE.lastIndex = 0;
      if (AD_SECRET_KEYS.has(lower) && typeof item === 'string') {
        out[key] = '[redacted]';
        continue;
      }
      out[key] = stripAdvertisingSecrets(item);
    }
    return out;
  }
  return value;
}

/**
 * Strips VT control sequences from plain terminal output so untrusted ad copy,
 * search terms, or campaign names cannot inject terminal escape codes.
 *
 * @param text - Rendered plain text.
 */
function safePlain(text: string): string {
  return stripVTControlCharacters(sanitizeString(text));
}

/**
 * Parses and validates a `--fields <csv>` option.
 *
 * @param raw - Raw flag value.
 */
export function parseFields(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const fields = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (fields.length === 0) {
    throw usageError('--fields must list at least one field name');
  }
  for (const field of fields) {
    if (!FIELD_NAME_RE.test(field)) {
      throw usageError(`Invalid field name "${field}" in --fields`);
    }
  }
  return [...new Set(fields)];
}

/**
 * Reads a direct or dot-delimited property from a record.
 *
 * @param record - Object to inspect.
 * @param path - Property name or dotted path.
 */
function readField(record: Record<string, unknown>, path: string): unknown {
  if (Object.prototype.hasOwnProperty.call(record, path)) return record[path];
  if (!path.includes('.')) return undefined;
  let current: unknown = record;
  for (const segment of path.split('.')) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * Picks only the requested fields from one record.
 *
 * @param record - Source object.
 * @param fields - Field list.
 */
function pickRecord(
  record: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const field of fields) {
    const value = readField(record, field);
    if (value !== undefined) projected[field] = value;
  }
  return projected;
}

/** Known collection envelope keys returned by advertising endpoints. */
const COLLECTION_KEYS = [
  'items',
  'rows',
  'platforms',
  'campaigns',
  'metrics',
  'breakdowns',
  'channels',
  'data',
] as const;

/**
 * Projects a response value deterministically according to `--fields`.
 * For collection envelopes (e.g. `{ items: [...] }`), projects each item
 * unless the requested fields match top-level keys of the envelope.
 *
 * @param value - Sanitized response value.
 * @param fields - Requested fields, or undefined for no projection.
 */
export function projectFields(
  value: unknown,
  fields: readonly string[] | undefined,
): unknown {
  if (!fields || fields.length === 0) return value;
  if (Array.isArray(value)) {
    return value.map((item) =>
      item && typeof item === 'object' && !Array.isArray(item)
        ? pickRecord(item as Record<string, unknown>, fields)
        : item,
    );
  }
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const hasTopLevelMatch = fields.some(
    (field) => readField(record, field) !== undefined,
  );
  const collectionKey = COLLECTION_KEYS.find((key) =>
    Array.isArray(record[key]),
  );
  if (collectionKey && !hasTopLevelMatch) {
    return {
      ...record,
      [collectionKey]: projectFields(record[collectionKey], fields),
    };
  }
  return pickRecord(record, fields);
}

/**
 * Validates an optional `YYYY-MM-DD` date flag.
 *
 * @param value - Raw flag value.
 * @param flag - Flag name for error messages.
 */
function optionalDate(
  value: string | undefined,
  flag: string,
): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!ISO_DATE_RE.test(trimmed)) {
    throw usageError(`--${flag} must be a date in YYYY-MM-DD format`);
  }
  return trimmed;
}

/**
 * Validates an enum value against an allowlist.
 *
 * @param value - Raw string value.
 * @param flag - Flag or argument name for errors.
 * @param allowed - Allowed values.
 */
function validateEnum<T extends string>(
  value: string,
  flag: string,
  allowed: readonly T[],
): T {
  const normalized = value.trim() as T;
  if (!allowed.includes(normalized)) {
    throw usageError(
      `Invalid ${flag} "${value}". Expected one of: ${allowed.join(', ')}`,
    );
  }
  return normalized;
}

/**
 * Parses a comma-separated string list.
 *
 * @param raw - Raw CSV string.
 * @param flag - Flag name for errors.
 */
function parseCsvList(raw: string, flag: string): string[] {
  const items = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (items.length === 0) {
    throw usageError(`--${flag} must contain at least one value`);
  }
  return [...new Set(items)];
}

/**
 * Validates a positive USD budget amount.
 *
 * @param value - Parsed number.
 * @param flag - Flag name for errors.
 */
function positiveBudget(value: number, flag: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw usageError(`--${flag} must be a positive number`);
  }
  return value;
}

/**
 * Executes an advertising Platform API call and enhances `403` missing-scope
 * errors with actionable User Panel instructions.
 *
 * @param ctx - Command context.
 * @param method - HTTP method.
 * @param path - Relative Platform API path.
 * @param options - Request options.
 */
async function adsRequest<T = unknown>(
  ctx: CommandContext,
  method: string,
  path: string,
  options: Parameters<ReturnType<CommandContext['api']>['request']>[2] = {},
): Promise<T> {
  try {
    return await ctx.api().request<T>(method, path, options);
  } catch (error) {
    if (error instanceof CliError && error.status === 403) {
      const hint =
        'Update Advertising scopes (advertising:read, advertising:write, advertising:publish) in User Panel -> Project -> Harness or Account -> Connected AI.';
      const msg = error.message.includes('User Panel')
        ? error.message
        : `${error.message}. ${hint}`;
      throw new CliError(msg, error.code, EXIT_CODES.remote, {
        status: error.status,
        details: error.details,
        traceId: error.traceId,
      });
    }
    throw error;
  }
}

/**
 * Extracts rows from a list response or collection envelope.
 *
 * @param value - Response payload.
 * @param keys - Candidate envelope keys.
 */
function extractRows(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object' && !Array.isArray(item),
    );
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(record[key])) {
        return extractRows(record[key], []);
      }
    }
  }
  return [];
}

/**
 * Renders a table from rows using either `--fields` or default columns.
 *
 * @param rows - Table rows.
 * @param defaultColumns - Preferred column order.
 * @param fields - Optional user-selected fields.
 */
function renderRowsTable(
  rows: ReadonlyArray<Record<string, unknown>>,
  defaultColumns: readonly string[],
  fields?: readonly string[],
): string {
  if (rows.length === 0) return '(none)';
  const cols =
    fields && fields.length > 0
      ? [...fields]
      : defaultColumns.filter((col) =>
          rows.some((row) => row[col] !== undefined),
        );
  const effectiveCols =
    cols.length > 0
      ? cols
      : [...new Set(rows.flatMap((row) => Object.keys(row)))].slice(0, 6);
  return safePlain(renderTable(rows, effectiveCols));
}

/**
 * Renders connected ad platforms for plain output.
 *
 * @param value - Sanitized response.
 * @param fields - Optional projected fields.
 */
function renderPlatforms(value: unknown, fields?: readonly string[]): string {
  const rows = extractRows(value, ['platforms', 'items', 'data']);
  return renderRowsTable(
    rows,
    ['platform', 'accountId', 'currency', 'status', 'lastSyncAt'],
    fields,
  );
}

/**
 * Renders an overview or attribution summary object plus optional breakdown rows.
 *
 * @param value - Sanitized response.
 * @param breakdownKeys - Candidate keys holding breakdown rows.
 * @param fields - Optional projected fields.
 */
function renderSummaryWithBreakdown(
  value: unknown,
  breakdownKeys: readonly string[],
  fields?: readonly string[],
): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return safePlain(renderPlain(value));
  }
  const record = value as Record<string, unknown>;
  const scalarEntries = Object.entries(record).filter(
    ([, v]) => v === null || v === undefined || typeof v !== 'object',
  );
  const lines: string[] = [];
  if (scalarEntries.length > 0) {
    lines.push(
      ...scalarEntries.map(
        ([k, v]) => `${k}: ${v === null || v === undefined ? '-' : String(v)}`,
      ),
    );
  }
  for (const key of breakdownKeys) {
    if (Array.isArray(record[key])) {
      const rows = extractRows(record[key], []);
      if (lines.length > 0) lines.push('');
      lines.push(renderRowsTable(rows, [], fields));
      break;
    }
  }
  if (lines.length === 0) return safePlain(renderPlain(value));
  return safePlain(lines.join('\n'));
}

/**
 * Renders a launch/approval response showing `approvalId` and User Panel review URL.
 *
 * @param value - Sanitized response.
 */
function renderLaunchResult(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return safePlain(renderPlain(value));
  }
  const record = value as Record<string, unknown>;
  const approval =
    record.approval && typeof record.approval === 'object'
      ? (record.approval as Record<string, unknown>)
      : null;
  const approvalId =
    (typeof approval?.id === 'string' && approval.id) ||
    (typeof record.approvalId === 'string' && record.approvalId) ||
    undefined;
  const status =
    (typeof record.status === 'string' && record.status) ||
    (typeof approval?.status === 'string' && approval.status) ||
    'unknown';
  const reviewUrl =
    (typeof record.approvalUrl === 'string' && record.approvalUrl) ||
    (typeof record.reviewUrl === 'string' && record.reviewUrl) ||
    undefined;
  const lines = [`status: ${status}`];
  if (approvalId) lines.push(`approvalId: ${approvalId}`);
  if (typeof approval?.operation === 'string') {
    lines.push(`operation: ${approval.operation}`);
  }
  if (typeof approval?.expiresAt === 'string') {
    lines.push(`expiresAt: ${approval.expiresAt}`);
  }
  if (reviewUrl) {
    lines.push(`reviewUrl: ${reviewUrl}`);
  }
  if (status === 'approval_required' || approval?.status === 'pending') {
    lines.push(
      'Owner approval is required in User Panel before any live ad spend starts.',
    );
  }
  return safePlain(lines.join('\n'));
}

/**
 * Extracts the current status string from an approval lookup payload.
 *
 * @param value - Approval response.
 */
function readApprovalStatus(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.status === 'string') return record.status.toLowerCase();
  if (
    record.approval &&
    typeof record.approval === 'object' &&
    typeof (record.approval as Record<string, unknown>).status === 'string'
  ) {
    return String(
      (record.approval as Record<string, unknown>).status,
    ).toLowerCase();
  }
  return undefined;
}

/**
 * Builds a draft campaign payload from `--file` and/or CLI flags while
 * enforcing Grow's `PAUSED`/`draft` spend-safety rule.
 *
 * @param ctx - Command context.
 * @param mode - `create` or `update`.
 */
async function buildDraftPayload(
  ctx: CommandContext,
  mode: 'create' | 'update',
): Promise<Record<string, unknown>> {
  const fileFlag = flagString(ctx.args.flags, 'file');
  let body: Record<string, unknown> = {};
  if (fileFlag !== undefined) {
    const parsed = parseJson(
      await readTextInput(ctx, fileFlag, 'campaign draft spec'),
      'campaign draft spec',
    );
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw usageError('Campaign draft spec must be a JSON object');
    }
    body = { ...(parsed as Record<string, unknown>) };
  }

  const name = flagString(ctx.args.flags, 'name');
  const platform = flagString(ctx.args.flags, 'platform');
  const dailyBudget = flagNumber(ctx.args.flags, 'daily-budget');
  const objective = flagString(ctx.args.flags, 'objective');
  const currency = flagString(ctx.args.flags, 'currency');

  if (name !== undefined) body.name = name;
  if (platform !== undefined) body.platform = platform;
  if (dailyBudget !== undefined) {
    body.dailyBudgetUsd = positiveBudget(dailyBudget, 'daily-budget');
  }
  if (objective !== undefined) {
    body.objective = validateEnum(
      objective,
      '--objective',
      ADVERTISING_OBJECTIVES,
    );
  }
  if (currency !== undefined) body.currency = currency.trim().toUpperCase();

  if (
    body.autoLaunch === true ||
    (typeof body.status === 'string' && body.status.toLowerCase() === 'active')
  ) {
    throw usageError(
      'Campaign drafts cannot activate live spend (status=active or autoLaunch=true is forbidden). Drafts stay PAUSED; use `growcodes ads launch` to request owner approval.',
    );
  }

  if (mode === 'create') {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      throw usageError('Provide --name <text> or a JSON spec with "name"');
    }
    if (typeof body.platform !== 'string' || !body.platform.trim()) {
      throw usageError(
        'Provide --platform <slug> or a JSON spec with "platform"',
      );
    }
    body.status = 'draft';
    body.initialState = 'PAUSED';
  } else if (Object.keys(body).length === 0) {
    throw usageError(
      'Provide --file <spec.json> or at least one field flag (--name, --platform, --daily-budget, --objective, --currency)',
    );
  }

  return body;
}

/** Advertising CLI commands (`growcodes ads <subcommand>`). */
export const adsCommands: CommandDef[] = [
  {
    path: ['ads', 'platforms'],
    summary: 'List connected advertising platforms and sync status',
    usage: 'ads platforms [--fields <csv>]',
    flags: FIELDS_FLAG,
    async run(ctx) {
      const fields = parseFields(flagString(ctx.args.flags, 'fields'));
      const raw = await adsRequest(
        ctx,
        'GET',
        `${await advertisingBase(ctx)}/platforms`,
        { query: { fields: fields?.join(',') } },
      );
      const data = projectFields(sanitizeAdvertisingValue(raw), fields);
      ctx.out.result(data, (v) => renderPlatforms(v, fields));
    },
  },
  {
    path: ['ads', 'overview'],
    summary: 'Show cross-platform advertising KPI summary',
    usage:
      'ads overview [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--platforms <csv>] [--fields <csv>]',
    flags: {
      from: { type: 'string', description: 'Start date (YYYY-MM-DD)' },
      to: { type: 'string', description: 'End date (YYYY-MM-DD)' },
      platforms: {
        type: 'string',
        description: 'Comma-separated platform slugs',
      },
      currency: { type: 'string', description: 'Reporting currency code' },
      ...FIELDS_FLAG,
    },
    async run(ctx) {
      const dateFrom = optionalDate(flagString(ctx.args.flags, 'from'), 'from');
      const dateTo = optionalDate(flagString(ctx.args.flags, 'to'), 'to');
      const platformsRaw = flagString(ctx.args.flags, 'platforms');
      const platforms = platformsRaw
        ? parseCsvList(platformsRaw, 'platforms').join(',')
        : undefined;
      const currency = flagString(ctx.args.flags, 'currency')
        ?.trim()
        .toUpperCase();
      const fields = parseFields(flagString(ctx.args.flags, 'fields'));
      const raw = await adsRequest(
        ctx,
        'GET',
        `${await advertisingBase(ctx)}/overview`,
        {
          query: {
            dateFrom,
            dateTo,
            platforms,
            currency,
            fields: fields?.join(','),
          },
        },
      );
      const data = projectFields(sanitizeAdvertisingValue(raw), fields);
      ctx.out.result(data, (v) =>
        renderSummaryWithBreakdown(
          v,
          ['platforms', 'byPlatform', 'items', 'rows'],
          fields,
        ),
      );
    },
  },
  {
    path: ['ads', 'metrics'],
    summary: 'Query granular advertising breakdown metrics',
    usage:
      'ads metrics --dimension <dim> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--platform <slug>] [--limit <n>] [--fields <csv>]',
    flags: {
      dimension: {
        type: 'string',
        alias: 'd',
        description: `Breakdown dimension (${ADVERTISING_METRIC_DIMENSIONS.join('|')})`,
      },
      from: { type: 'string', description: 'Start date (YYYY-MM-DD)' },
      to: { type: 'string', description: 'End date (YYYY-MM-DD)' },
      platform: { type: 'string', description: 'Filter by platform slug' },
      limit: {
        type: 'number',
        description: 'Maximum rows to return (1-200)',
      },
      ...FIELDS_FLAG,
    },
    async run(ctx) {
      const dimRaw = flagString(ctx.args.flags, 'dimension');
      if (!dimRaw) {
        throw usageError(
          `Missing --dimension (${ADVERTISING_METRIC_DIMENSIONS.join('|')})`,
        );
      }
      const dimension = validateEnum(
        dimRaw,
        '--dimension',
        ADVERTISING_METRIC_DIMENSIONS,
      );
      const dateFrom = optionalDate(flagString(ctx.args.flags, 'from'), 'from');
      const dateTo = optionalDate(flagString(ctx.args.flags, 'to'), 'to');
      const platform = flagString(ctx.args.flags, 'platform')?.trim();
      const limit = flagNumber(ctx.args.flags, 'limit');
      if (
        limit !== undefined &&
        (!Number.isInteger(limit) || limit < 1 || limit > 200)
      ) {
        throw usageError('--limit must be an integer between 1 and 200');
      }
      const fields = parseFields(flagString(ctx.args.flags, 'fields'));
      const raw = await adsRequest(
        ctx,
        'POST',
        `${await advertisingBase(ctx)}/metrics/query`,
        {
          body: {
            dimensions: [dimension],
            ...(dateFrom ? { dateFrom } : {}),
            ...(dateTo ? { dateTo } : {}),
            ...(platform ? { filters: { platform } } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(fields ? { fields } : {}),
          },
        },
      );
      const data = projectFields(sanitizeAdvertisingValue(raw), fields);
      ctx.out.result(data, (v) =>
        renderRowsTable(
          extractRows(v, ['rows', 'items', 'metrics', 'breakdowns', 'data']),
          [dimension, 'impressions', 'clicks', 'spendUsd', 'conversions'],
          fields,
        ),
      );
    },
  },
  {
    path: ['ads', 'estimate'],
    summary: 'Run pre-launch advertising cost and reach estimator',
    usage:
      'ads estimate --platforms <csv> --budget <usd> --geo <csv> [--keywords <csv>] [--objective <leads|sales|traffic|awareness>]',
    flags: {
      platforms: {
        type: 'string',
        description: 'Comma-separated target platform slugs',
      },
      budget: { type: 'number', description: 'Proposed budget in USD' },
      geo: {
        type: 'string',
        description: 'Comma-separated target country/region codes',
      },
      keywords: {
        type: 'string',
        description: 'Comma-separated seed keywords',
      },
      objective: {
        type: 'string',
        description: `Campaign objective (${ADVERTISING_OBJECTIVES.join('|')})`,
      },
    },
    async run(ctx) {
      const platformsRaw = flagString(ctx.args.flags, 'platforms');
      if (!platformsRaw) throw usageError('Missing --platforms <csv>');
      const platforms = parseCsvList(platformsRaw, 'platforms');

      const budgetRaw = flagNumber(ctx.args.flags, 'budget');
      if (budgetRaw === undefined) throw usageError('Missing --budget <usd>');
      const budgetUsd = positiveBudget(budgetRaw, 'budget');

      const geoRaw = flagString(ctx.args.flags, 'geo');
      if (!geoRaw) throw usageError('Missing --geo <csv>');
      const geo = parseCsvList(geoRaw, 'geo');

      const keywordsRaw = flagString(ctx.args.flags, 'keywords');
      const keywords = keywordsRaw
        ? parseCsvList(keywordsRaw, 'keywords')
        : undefined;
      const objectiveRaw = flagString(ctx.args.flags, 'objective');
      const objective = objectiveRaw
        ? validateEnum(objectiveRaw, '--objective', ADVERTISING_OBJECTIVES)
        : undefined;

      const raw = await adsRequest(
        ctx,
        'POST',
        `${await advertisingBase(ctx)}/cost-estimates`,
        {
          body: {
            platforms,
            budgetUsd,
            geo,
            ...(keywords ? { keywords } : {}),
            ...(objective ? { objective } : {}),
          },
        },
      );
      const data = sanitizeAdvertisingValue(raw);
      ctx.out.result(data, (v) =>
        renderSummaryWithBreakdown(v, ['scenarios', 'platforms', 'estimates']),
      );
    },
  },
  {
    path: ['ads', 'campaigns'],
    summary: 'List advertising campaigns or inspect one campaign',
    usage:
      'ads campaigns [campaignId] [--status <draft|pending_approval|paused|active|archived>] [--platform <slug>] [--fields <csv>]',
    maxArgs: 1,
    flags: {
      status: {
        type: 'string',
        description: `Filter by status (${ADVERTISING_CAMPAIGN_STATUSES.join('|')})`,
      },
      platform: { type: 'string', description: 'Filter by platform slug' },
      limit: {
        type: 'number',
        description: 'Maximum campaigns to return (1-100)',
      },
      ...FIELDS_FLAG,
    },
    async run(ctx) {
      const campaignId = ctx.args.positionals[0];
      const fields = parseFields(flagString(ctx.args.flags, 'fields'));
      const base = await advertisingBase(ctx);

      if (campaignId) {
        const raw = await adsRequest(
          ctx,
          'GET',
          `${base}/campaigns/${seg(campaignId)}`,
          { query: { fields: fields?.join(',') } },
        );
        const data = projectFields(sanitizeAdvertisingValue(raw), fields);
        ctx.out.result(data, (v) => safePlain(renderPlain(v)));
        return;
      }

      const statusRaw = flagString(ctx.args.flags, 'status');
      const status = statusRaw
        ? validateEnum(statusRaw, '--status', ADVERTISING_CAMPAIGN_STATUSES)
        : undefined;
      const platform = flagString(ctx.args.flags, 'platform')?.trim();
      const limit = flagNumber(ctx.args.flags, 'limit');
      if (
        limit !== undefined &&
        (!Number.isInteger(limit) || limit < 1 || limit > 100)
      ) {
        throw usageError('--limit must be an integer between 1 and 100');
      }

      const raw = await adsRequest(ctx, 'GET', `${base}/campaigns`, {
        query: { status, platform, limit, fields: fields?.join(',') },
      });
      const data = projectFields(sanitizeAdvertisingValue(raw), fields);
      ctx.out.result(data, (v) =>
        renderRowsTable(
          extractRows(v, ['campaigns', 'items', 'data']),
          ['id', 'name', 'platform', 'status', 'dailyBudgetUsd'],
          fields,
        ),
      );
    },
  },
  {
    path: ['ads', 'draft'],
    summary: 'Create/update PAUSED campaign drafts or run pre-flight preview',
    usage:
      'ads draft <create|update|preview> [campaignId] [--file <spec.json> | --name <text> --platform <slug> --daily-budget <usd>]',
    maxArgs: 2,
    flags: {
      ...FILE_FLAG,
      name: { type: 'string', description: 'Campaign name' },
      platform: { type: 'string', description: 'Target ad platform slug' },
      'daily-budget': {
        type: 'number',
        description: 'Proposed daily budget in USD',
      },
      objective: {
        type: 'string',
        description: `Campaign objective (${ADVERTISING_OBJECTIVES.join('|')})`,
      },
      currency: { type: 'string', description: 'Budget currency code' },
    },
    details:
      'All campaign drafts default to PAUSED. Live launches and activations always go through `growcodes ads launch` and owner approval in User Panel.',
    async run(ctx) {
      const action = validateEnum(
        requireArg(ctx, 0, 'action'),
        '<action>',
        ADVERTISING_DRAFT_ACTIONS,
      );
      const base = await advertisingBase(ctx);

      if (action === 'create') {
        if (ctx.args.positionals[1]) {
          throw usageError('`ads draft create` does not take a <campaignId>');
        }
        const body = await buildDraftPayload(ctx, 'create');
        const raw = await adsRequest(ctx, 'POST', `${base}/campaigns`, {
          body,
        });
        const data = sanitizeAdvertisingValue(raw);
        ctx.out.result(data, (v) => safePlain(renderPlain(v)));
        return;
      }

      const campaignId = requireArg(ctx, 1, 'campaignId');
      if (action === 'update') {
        const body = await buildDraftPayload(ctx, 'update');
        const raw = await adsRequest(
          ctx,
          'PATCH',
          `${base}/campaigns/${seg(campaignId)}`,
          { body },
        );
        const data = sanitizeAdvertisingValue(raw);
        ctx.out.result(data, (v) => safePlain(renderPlain(v)));
        return;
      }

      const raw = await adsRequest(
        ctx,
        'POST',
        `${base}/campaigns/${seg(campaignId)}/preview`,
        { body: {} },
      );
      const data = sanitizeAdvertisingValue(raw);
      ctx.out.result(data, (v) =>
        renderSummaryWithBreakdown(v, ['warnings', 'checks', 'issues']),
      );
    },
  },
  {
    path: ['ads', 'creative'],
    summary: 'Generate AI advertising creatives (image, video, audio)',
    usage:
      'ads creative generate --kind <image|video|audio> --prompt <text> [--aspect-ratio <1:1|16:9|9:16|4:5>] [--campaign-id <id>] [--wait]',
    maxArgs: 1,
    flags: {
      kind: {
        type: 'string',
        description: `Creative kind (${ADVERTISING_CREATIVE_KINDS.join('|')})`,
      },
      prompt: { type: 'string', description: 'Creative generation prompt' },
      'aspect-ratio': {
        type: 'string',
        description: `Aspect ratio (${ADVERTISING_ASPECT_RATIOS.join('|')})`,
      },
      'campaign-id': {
        type: 'string',
        description: 'Optional campaign ID to attach the asset to',
      },
      wait: {
        type: 'boolean',
        description: 'Wait for generation to finish before returning',
      },
    },
    details:
      'Displays asset metadata without printing signed storage URLs or credentials.',
    async run(ctx) {
      const sub = requireArg(ctx, 0, 'generate');
      if (sub !== 'generate') {
        throw usageError(
          `Unknown creative action "${sub}". Usage: growcodes ads creative generate --kind <image|video|audio> --prompt <text>`,
        );
      }
      const kindRaw = flagString(ctx.args.flags, 'kind');
      if (!kindRaw) {
        throw usageError(
          `Missing --kind (${ADVERTISING_CREATIVE_KINDS.join('|')})`,
        );
      }
      const kind = validateEnum(kindRaw, '--kind', ADVERTISING_CREATIVE_KINDS);
      const prompt = flagString(ctx.args.flags, 'prompt')?.trim();
      if (!prompt) throw usageError('Missing --prompt <text>');

      const aspectRaw = flagString(ctx.args.flags, 'aspect-ratio');
      const aspectRatio = aspectRaw
        ? validateEnum(aspectRaw, '--aspect-ratio', ADVERTISING_ASPECT_RATIOS)
        : undefined;
      const campaignId = flagString(ctx.args.flags, 'campaign-id')?.trim();
      const wait = flagBool(ctx.args.flags, 'wait');

      const raw = await adsRequest(
        ctx,
        'POST',
        `${await advertisingBase(ctx)}/creatives/generate`,
        {
          body: {
            kind,
            prompt,
            ...(aspectRatio ? { aspectRatio } : {}),
            ...(campaignId ? { campaignId } : {}),
            ...(wait ? { wait: true } : {}),
          },
          timeoutMs: wait ? 300_000 : 60_000,
        },
      );
      const data = sanitizeAdvertisingValue(raw);
      ctx.out.result(data, (v) => safePlain(renderPlain(v)));
    },
  },
  {
    path: ['ads', 'launch'],
    summary:
      'Queue an owner-approved campaign launch, activation, pause, or budget increase',
    usage:
      'ads launch <campaignId> --action <launch|activate|budget_increase|pause> [--max-daily-budget <usd>] [--max-total-budget <usd>] [--rationale <text>] [--yes]',
    maxArgs: 1,
    flags: {
      action: {
        type: 'string',
        description: `Action (${ADVERTISING_LAUNCH_ACTIONS.join('|')})`,
      },
      'max-daily-budget': {
        type: 'number',
        description: 'Maximum daily budget ceiling in USD',
      },
      'max-total-budget': {
        type: 'number',
        description: 'Maximum total budget ceiling in USD',
      },
      rationale: {
        type: 'string',
        description: 'Reason for the launch or spend change (10-1000 chars)',
      },
      ...YES_FLAG,
    },
    details:
      'Requires interactive confirmation or --yes. Spend-increasing actions ALWAYS queue a durable owner-approval request in User Panel rather than activating live spend directly.',
    async run(ctx) {
      const campaignId = requireArg(ctx, 0, 'campaignId');
      const actionRaw = flagString(ctx.args.flags, 'action');
      if (!actionRaw) {
        throw usageError(
          `Missing --action (${ADVERTISING_LAUNCH_ACTIONS.join('|')})`,
        );
      }
      const action = validateEnum(
        actionRaw,
        '--action',
        ADVERTISING_LAUNCH_ACTIONS,
      );
      const maxDailyRaw = flagNumber(ctx.args.flags, 'max-daily-budget');
      const maxDailyBudgetUsd =
        maxDailyRaw !== undefined
          ? positiveBudget(maxDailyRaw, 'max-daily-budget')
          : undefined;
      const maxTotalRaw = flagNumber(ctx.args.flags, 'max-total-budget');
      const maxTotalBudgetUsd =
        maxTotalRaw !== undefined
          ? positiveBudget(maxTotalRaw, 'max-total-budget')
          : undefined;
      const rationale = flagString(ctx.args.flags, 'rationale')?.trim();
      if (
        rationale !== undefined &&
        (rationale.length < 10 || rationale.length > 1000)
      ) {
        throw usageError('--rationale must be between 10 and 1000 characters');
      }

      const summary = [
        `Campaign: ${campaignId}`,
        `Action: ${action}`,
        ...(maxDailyBudgetUsd !== undefined
          ? [`Max daily budget: $${maxDailyBudgetUsd} USD`]
          : []),
        ...(maxTotalBudgetUsd !== undefined
          ? [`Max total budget: $${maxTotalBudgetUsd} USD`]
          : []),
        ...(rationale ? [`Rationale: ${rationale}`] : []),
        action === 'pause'
          ? 'This will request pausing the campaign.'
          : 'This will queue a durable owner-approval request in User Panel (no live spend starts until approved).',
      ].join('\n');

      if (!flagBool(ctx.args.flags, 'yes')) {
        if (!ctx.rt.io.stdinIsTTY) {
          throw new CliError(
            `${safePlain(summary)}\nRe-run with --yes to confirm.`,
            'confirmation_required',
            EXIT_CODES.usage,
          );
        }
        ctx.rt.io.stderr.write(`${safePlain(summary)}\n`);
        const confirmed = await askYesNo(
          ctx.rt,
          'Submit this advertising launch request? [y/N] ',
        );
        if (!confirmed) {
          ctx.out.result(
            {
              status: 'cancelled',
              campaignId,
              action,
            },
            () => 'Cancelled. No advertising request was submitted.',
          );
          return EXIT_CODES.remote;
        }
      }

      const raw = await adsRequest(
        ctx,
        'POST',
        `${await advertisingBase(ctx)}/campaigns/${seg(campaignId)}/launch`,
        {
          body: {
            action,
            confirm: true,
            ...(maxDailyBudgetUsd !== undefined ? { maxDailyBudgetUsd } : {}),
            ...(maxTotalBudgetUsd !== undefined ? { maxTotalBudgetUsd } : {}),
            ...(rationale ? { rationale } : {}),
          },
        },
      );
      const data = sanitizeAdvertisingValue(raw);
      ctx.out.result(data, renderLaunchResult);
    },
  },
  {
    path: ['ads', 'attribution'],
    summary: 'Show first-party conversion and revenue attribution summary',
    usage:
      'ads attribution [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--model <first_touch|last_touch|linear|time_decay>] [--platform <slug>] [--fields <csv>]',
    flags: {
      from: { type: 'string', description: 'Start date (YYYY-MM-DD)' },
      to: { type: 'string', description: 'End date (YYYY-MM-DD)' },
      model: {
        type: 'string',
        description: `Attribution model (${ADVERTISING_ATTRIBUTION_MODELS.join('|')})`,
      },
      platform: { type: 'string', description: 'Filter by platform slug' },
      ...FIELDS_FLAG,
    },
    async run(ctx) {
      const dateFrom = optionalDate(flagString(ctx.args.flags, 'from'), 'from');
      const dateTo = optionalDate(flagString(ctx.args.flags, 'to'), 'to');
      const modelRaw = flagString(ctx.args.flags, 'model');
      const model = modelRaw
        ? validateEnum(modelRaw, '--model', ADVERTISING_ATTRIBUTION_MODELS)
        : undefined;
      const platform = flagString(ctx.args.flags, 'platform')?.trim();
      const fields = parseFields(flagString(ctx.args.flags, 'fields'));

      const raw = await adsRequest(
        ctx,
        'GET',
        `${await advertisingBase(ctx)}/attribution`,
        {
          query: {
            dateFrom,
            dateTo,
            model,
            platform,
            fields: fields?.join(','),
          },
        },
      );
      const data = projectFields(sanitizeAdvertisingValue(raw), fields);
      ctx.out.result(data, (v) =>
        renderSummaryWithBreakdown(
          v,
          ['channels', 'platforms', 'breakdowns', 'rows', 'items'],
          fields,
        ),
      );
    },
  },
  {
    path: ['ads', 'approval'],
    summary: 'Inspect or poll a durable advertising owner-approval request',
    usage: 'ads approval <approvalId> [--wait] [--timeout <sec>]',
    maxArgs: 1,
    flags: {
      wait: {
        type: 'boolean',
        description: 'Poll until the approval reaches a terminal state',
      },
      timeout: {
        type: 'number',
        description: `Maximum wait time in seconds (default ${DEFAULT_APPROVAL_TIMEOUT_SEC}, max ${MAX_APPROVAL_TIMEOUT_SEC})`,
      },
    },
    async run(ctx) {
      const approvalId = requireArg(ctx, 0, 'approvalId');
      const wait = flagBool(ctx.args.flags, 'wait');
      const timeoutSec =
        flagNumber(ctx.args.flags, 'timeout') ?? DEFAULT_APPROVAL_TIMEOUT_SEC;
      if (
        !Number.isFinite(timeoutSec) ||
        timeoutSec < 1 ||
        timeoutSec > MAX_APPROVAL_TIMEOUT_SEC
      ) {
        throw usageError(
          `--timeout must be between 1 and ${MAX_APPROVAL_TIMEOUT_SEC} seconds`,
        );
      }

      const path = `${await advertisingBase(ctx)}/approvals/${seg(approvalId)}`;
      const deadline = ctx.rt.now() + timeoutSec * 1000;

      for (;;) {
        const raw = await adsRequest(ctx, 'GET', path);
        const data = sanitizeAdvertisingValue(raw);
        const status = readApprovalStatus(data);

        if (!wait || (status && TERMINAL_APPROVAL_STATUSES.has(status))) {
          ctx.out.result(data, renderLaunchResult);
          return;
        }
        const remaining = deadline - ctx.rt.now();
        if (remaining <= 0) {
          throw new CliError(
            `Approval ${approvalId} is still "${status ?? 'pending'}" after ${timeoutSec}s. Check User Panel -> Project -> Integrations -> Approvals.`,
            'approval_wait_timeout',
            EXIT_CODES.remote,
          );
        }
        await ctx.rt.sleep(Math.min(APPROVAL_POLL_MS, remaining));
      }
    },
  },
];
