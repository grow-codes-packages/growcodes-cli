/**
 * Project commands: projects, status, spec, features, plan, logo. Bodies
 * follow the Platform API DTOs (`harness-project.dto.ts`).
 */
import path from 'node:path';
import { flagNumber, flagString, type FlagSpec } from '../args.js';
import { LOGO_MAX_BYTES } from '../constants.js';
import { usageError } from '../errors.js';
import { renderTable } from '../output.js';
import { sendHeartbeat } from './auth.js';
import {
  FILE_FLAG,
  parseJson,
  readBytesInput,
  readTextInput,
  requireArg,
  seg,
} from './helpers.js';
import { optionalUuid, serviceName } from './stack.js';
import type { SpecificationReview } from '../wire-types.js';
import type { CommandContext, CommandDef } from './types.js';
import { workspacePath } from './workspace.js';

/** Allowed logo types by file extension. */
export const LOGO_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

/** Fields `PATCH .../specification` accepts. */
const SPEC_KEYS = ['name', 'summary', 'domains'] as const;

/** Fields one specification domain accepts. */
const DOMAIN_KEYS = [
  'id',
  'title',
  'description',
  'facts',
  'updatedAt',
] as const;

/** Feature statuses accepted by the API. */
export const FEATURE_STATUSES = [
  'done',
  'working',
  'failed',
  'not-started',
] as const;

/** Feature types accepted on create. */
export const FEATURE_TYPES = ['domain', 'group', 'feature'] as const;

/** Fields create/update feature accept. */
const FEATURE_KEYS = [
  'title',
  'description',
  'subtitle',
  'status',
  'parentId',
  'phaseId',
  'isMvp',
  'specs',
  'type',
] as const;

/**
 * Path prefix of the selected project.
 *
 * @param ctx - Command context.
 */
export async function projectPath(ctx: CommandContext): Promise<string> {
  return `projects/${seg(await ctx.projectId())}`;
}

/**
 * Reads an optional JSON object from `--file` (`-` = stdin).
 *
 * @param ctx - Command context.
 * @param what - Description for errors.
 */
async function jsonFileObject(
  ctx: CommandContext,
  what: string,
): Promise<Record<string, unknown>> {
  const file = flagString(ctx.args.flags, 'file');
  if (file === undefined) return {};
  const parsed = parseJson(await readTextInput(ctx, file, what), what);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw usageError(`${what} must be a JSON object`);
  return parsed as Record<string, unknown>;
}

/**
 * Rejects keys the API does not accept (it refuses unknown fields).
 *
 * @param body - Body.
 * @param allowed - Allowed keys.
 * @param what - Description for errors.
 */
function onlyKeys(
  body: Record<string, unknown>,
  allowed: readonly string[],
  what: string,
): void {
  const extra = Object.keys(body).filter((key) => !allowed.includes(key));
  if (extra.length)
    throw usageError(
      `${what} has unknown field(s) ${extra.join(', ')}; allowed: ${allowed.join(', ')}`,
    );
}

/**
 * Validates and builds the specification update body
 * `{ name?, summary?, domains?: [{ id?, title?, description?, facts? }] }`.
 *
 * @param input - JSON from the file merged with flags.
 */
export function specificationBody(
  input: Record<string, unknown>,
): Record<string, unknown> {
  onlyKeys(input, SPEC_KEYS, 'The specification');
  if (
    input.name !== undefined &&
    (typeof input.name !== 'string' ||
      !input.name.trim() ||
      input.name.length > 100)
  ) {
    throw usageError('name must be 1-100 characters');
  }
  if (
    input.summary !== undefined &&
    (typeof input.summary !== 'string' || input.summary.length > 2000)
  ) {
    throw usageError('summary must be at most 2000 characters');
  }
  if (input.domains !== undefined) {
    if (!Array.isArray(input.domains) || input.domains.length > 20)
      throw usageError('domains must be an array of at most 20 domains');
    input.domains.forEach((domain, i) => {
      if (!domain || typeof domain !== 'object' || Array.isArray(domain))
        throw usageError(`domains[${i}] must be an object`);
      onlyKeys(domain as Record<string, unknown>, DOMAIN_KEYS, `domains[${i}]`);
      const facts = (domain as { facts?: unknown }).facts;
      if (facts !== undefined && (!Array.isArray(facts) || facts.length > 100))
        throw usageError(`domains[${i}].facts must be an array (max 100)`);
    });
  }
  if (
    input.name === undefined &&
    input.summary === undefined &&
    !(Array.isArray(input.domains) && input.domains.length)
  ) {
    throw usageError(
      'Send name, summary or domains (--file spec.json, --name, --summary)',
    );
  }
  return input;
}

/**
 * Builds a create/update feature body from `--file` JSON and flags.
 *
 * @param ctx - Command context.
 * @param create - Whether this is a create (title/description required).
 */
export async function featureBody(
  ctx: CommandContext,
  create: boolean,
): Promise<Record<string, unknown>> {
  const body = await jsonFileObject(ctx, 'The feature');
  const f = ctx.args.flags;
  for (const [flag, key] of [
    ['title', 'title'],
    ['description', 'description'],
    ['subtitle', 'subtitle'],
    ['status', 'status'],
    ['parent-id', 'parentId'],
    ['phase-id', 'phaseId'],
    ['type', 'type'],
  ] as const) {
    const value = flagString(f, flag);
    if (value !== undefined) body[key] = value;
  }
  if (typeof f.mvp === 'boolean') body.isMvp = f.mvp;
  const specsFile = flagString(f, 'specs');
  if (specsFile !== undefined)
    body.specs = parseJson(
      await readTextInput(ctx, specsFile, 'the specs'),
      'Specs',
    );
  onlyKeys(body, FEATURE_KEYS, 'The feature');
  if (!create && body.type !== undefined)
    throw usageError('type can only be set when creating a feature');
  if (create || body.title !== undefined) {
    if (typeof body.title !== 'string' || body.title.trim().length < 3)
      throw usageError('title must be at least 3 characters');
  }
  if (create || body.description !== undefined) {
    if (
      typeof body.description !== 'string' ||
      body.description.trim().length < 10
    )
      throw usageError('description must be at least 10 characters');
  }
  if (
    body.status !== undefined &&
    !FEATURE_STATUSES.includes(body.status as never)
  )
    throw usageError(`status must be one of ${FEATURE_STATUSES.join(', ')}`);
  if (body.type !== undefined && !FEATURE_TYPES.includes(body.type as never))
    throw usageError(`type must be one of ${FEATURE_TYPES.join(', ')}`);
  if (body.specs !== undefined) {
    if (!Array.isArray(body.specs) || body.specs.length > 100)
      throw usageError(
        'specs must be an array of at most 100 {id, title, description}',
      );
    body.specs.forEach((spec, i) => {
      const s = spec as Record<string, unknown>;
      if (
        !s ||
        typeof s.id !== 'string' ||
        typeof s.title !== 'string' ||
        typeof s.description !== 'string'
      ) {
        throw usageError(`specs[${i}] needs string id, title and description`);
      }
    });
  }
  if (!create && Object.keys(body).length === 0)
    throw usageError('Nothing to update; pass --file or field flags');
  return body;
}

/**
 * Builds the logo upload body `{ mimeType, contentBase64 }`.
 *
 * @param fileName - File name (decides the MIME type).
 * @param bytes - File bytes.
 */
export function logoBody(
  fileName: string,
  bytes: Buffer,
): { mimeType: string; contentBase64: string } {
  const mimeType = LOGO_MIME_TYPES[path.extname(fileName).toLowerCase()];
  if (!mimeType) throw usageError('Logo must be a .png, .svg or .webp file');
  if (bytes.length === 0) throw usageError('Logo file is empty');
  if (bytes.length > LOGO_MAX_BYTES)
    throw usageError('Logo must be 2 MB or smaller');
  return { mimeType, contentBase64: bytes.toString('base64') };
}

/**
 * Plain rendering of a specification.
 *
 * @param value - `{ name, summary, domains }`.
 */
export function renderSpecification(value: unknown): string {
  const spec = (value ?? {}) as {
    name?: string;
    summary?: string | null;
    domains?: Array<Record<string, unknown>>;
  };
  const lines = [
    `# ${spec.name ?? '(unnamed)'}`,
    '',
    spec.summary ?? '(no summary)',
  ];
  for (const domain of spec.domains ?? []) {
    lines.push(
      '',
      `## ${String(domain.title ?? '(untitled)')}${domain.id ? `  [${String(domain.id)}]` : ''}`,
    );
    if (domain.description) lines.push('', String(domain.description));
    const facts = Array.isArray(domain.facts) ? domain.facts : [];
    for (const fact of facts)
      lines.push(`- ${typeof fact === 'string' ? fact : JSON.stringify(fact)}`);
  }
  return lines.join('\n');
}

/** Flags of features create/update. */
const FEATURE_FLAGS: FlagSpec = {
  ...FILE_FLAG,
  title: { type: 'string', description: 'Title (3-255 characters)' },
  description: {
    type: 'string',
    description: 'Description (at least 10 characters)',
  },
  subtitle: { type: 'string', description: 'Subtitle' },
  status: { type: 'string', description: FEATURE_STATUSES.join(' | ') },
  'parent-id': { type: 'string', description: 'Parent feature id' },
  'phase-id': { type: 'string', description: 'Phase id' },
  mvp: { type: 'boolean', description: 'Part of the MVP (--no-mvp to unset)' },
  specs: {
    type: 'string',
    description: 'JSON file with [{id, title, description}] (- = stdin)',
  },
};

/**
 * Renders a specification review.
 *
 * @param value - Review.
 */
export function renderSpecificationReview(value: unknown): string {
  const review = (value ?? {}) as Partial<SpecificationReview>;
  const counts = review.counts;
  const lines = [
    `Specification: ${review.level ?? '-'} (${review.completeness ?? '-'}/100)`,
  ];
  if (counts)
    lines.push(
      `Domains ${counts.domains}, facts ${counts.facts}, features ${counts.features}, summary ${counts.summaryChars} characters`,
    );
  lines.push(`Describe phase: ${review.describeDone ? 'done' : 'not done'}`);
  const gaps = review.gaps ?? [];
  if (gaps.length) {
    lines.push('', 'Missing or thin:');
    for (const gap of gaps) lines.push(`- ${gap.topic}: ${gap.why}`);
  }
  const questions = review.questions ?? [];
  if (questions.length) {
    lines.push('', 'Questions to answer:');
    for (const question of questions) lines.push(`- ${question}`);
  }
  if (review.level === 'empty' || review.level === 'thin')
    lines.push(
      '',
      'Brainstorm the answers with your AI app (skill grow-brainstorm-specification), or edit with `growcodes spec set`.',
    );
  return lines.join('\n');
}

/** Time limit of `features attach`: a 5 MB file comes in many pieces. */
const ATTACH_TIMEOUT_MS = 180_000;

/**
 * Builds the body of `features attach`: one source and a description. Grow
 * reads the picture itself, so no image data is sent.
 *
 * @param ctx - Command context.
 */
export function featureImageBody(ctx: CommandContext): Record<string, unknown> {
  const f = ctx.args.flags;
  const file = flagString(f, 'path');
  const service = flagString(f, 'service');
  const sandboxId = optionalUuid(flagString(f, 'sandbox-id'), 'sandbox-id');
  const browserSessionId = flagString(f, 'browser-session');
  const description = flagString(f, 'description');
  if ((file === undefined) === (browserSessionId === undefined))
    throw usageError('Provide either --path <file> or --browser-session <id>');
  if (browserSessionId !== undefined && (service || sandboxId))
    throw usageError('--service and --sandbox-id only go with --path');
  if (service !== undefined && sandboxId !== undefined)
    throw usageError('Use --service or --sandbox-id, not both');
  if (
    browserSessionId !== undefined &&
    !/^[A-Za-z0-9_-]{1,128}$/.test(browserSessionId)
  )
    throw usageError('Invalid --browser-session id');
  if (description !== undefined && description.length > 4000)
    throw usageError('description must be at most 4000 characters');
  return {
    ...(file !== undefined ? { path: workspacePath(file) } : {}),
    ...(service !== undefined ? { service: serviceName(service) } : {}),
    ...(sandboxId ? { sandboxId } : {}),
    ...(browserSessionId !== undefined ? { browserSessionId } : {}),
    ...(description !== undefined ? { description } : {}),
  };
}

/** Project commands. */
export const projectCommands: CommandDef[] = [
  {
    path: ['projects'],
    summary: 'List projects this login can use',
    usage: 'projects',
    async run(ctx) {
      const projects = await ctx.api().request<unknown[]>('GET', 'projects');
      const defaultId = (await ctx.config.load()).defaultProjectId;
      ctx.out.result(projects, (value) => {
        const rows = (Array.isArray(value) ? value : []) as Record<
          string,
          unknown
        >[];
        return renderTable(
          rows.map((row) => ({
            ...row,
            default: row.id === defaultId ? '*' : '',
          })),
          ['default', 'id', 'name', 'status'],
        );
      });
    },
  },
  {
    path: ['status'],
    summary: 'Show the project journey, stack and harness status',
    usage: 'status [--project <id>]',
    async run(ctx) {
      const projectId = await ctx.projectId();
      ctx.out.result(
        await ctx.api().request('GET', `projects/${seg(projectId)}/status`),
      );
      await sendHeartbeat(ctx, projectId);
    },
  },
  {
    path: ['spec', 'get'],
    summary: 'Print the project specification (name, summary, domains)',
    usage: 'spec get [--project <id>]',
    async run(ctx) {
      ctx.out.result(
        await ctx
          .api()
          .request('GET', `${await projectPath(ctx)}/specification`),
        renderSpecification,
      );
    },
  },
  {
    path: ['spec', 'review'],
    summary:
      'Check how complete the specification is: score, missing topics and questions to ask',
    usage: 'spec review [--project <id>]',
    details:
      'A deterministic check (no AI). When the level is empty or thin, brainstorm the missing topics with\n' +
      'your AI app (skill grow-brainstorm-specification) or edit the specification with `growcodes spec set`.',
    async run(ctx) {
      ctx.out.result(
        await ctx
          .api()
          .request<SpecificationReview>(
            'GET',
            `${await projectPath(ctx)}/specification/review`,
          ),
        renderSpecificationReview,
      );
    },
  },
  {
    path: ['spec', 'set'],
    summary: 'Update name, summary and domains of the specification',
    usage: 'spec set (--file <spec.json|-> | --name <name> | --summary <text>)',
    details:
      'spec.json: { "name"?, "summary"?, "domains"?: [{ "id"?, "title"?, "description"?, "facts"?: [] }] }.\n' +
      'A domain with an id is updated; one without is created. Tip: `growcodes spec get --json` shows the ids.',
    flags: {
      ...FILE_FLAG,
      name: { type: 'string', description: 'Project name (1-100 characters)' },
      summary: { type: 'string', description: 'Summary (max 2000 characters)' },
    },
    async run(ctx) {
      const body = await jsonFileObject(ctx, 'The specification');
      for (const key of ['name', 'summary'] as const) {
        const value = flagString(ctx.args.flags, key);
        if (value !== undefined) body[key] = value;
      }
      const result = await ctx
        .api()
        .request('PATCH', `${await projectPath(ctx)}/specification`, {
          body: specificationBody(body),
        });
      ctx.out.result(result ?? { updated: true }, (value) =>
        value && typeof value === 'object' && 'domains' in (value as object)
          ? renderSpecification(value)
          : 'Specification updated.',
      );
    },
  },
  {
    path: ['features'],
    summary: 'List project features',
    usage: 'features [--project <id>]',
    async run(ctx) {
      ctx.out.result(
        await ctx.api().request('GET', `${await projectPath(ctx)}/features`),
      );
    },
  },
  {
    path: ['features', 'get'],
    summary: 'Show one feature',
    usage: 'features get <featureId>',
    maxArgs: 1,
    async run(ctx) {
      const featureId = requireArg(ctx, 0, 'featureId');
      ctx.out.result(
        await ctx
          .api()
          .request(
            'GET',
            `${await projectPath(ctx)}/features/${seg(featureId)}`,
          ),
      );
    },
  },
  {
    path: ['features', 'create'],
    summary: 'Create a feature (title, description, optional specs)',
    usage:
      'features create (--file <feature.json|-> | --title <t> --description <d>) [--specs <specs.json>] [--type feature|group|domain]',
    flags: {
      ...FEATURE_FLAGS,
      type: { type: 'string', description: FEATURE_TYPES.join(' | ') },
    },
    async run(ctx) {
      const body = await featureBody(ctx, true);
      ctx.out.result(
        await ctx
          .api()
          .request('POST', `${await projectPath(ctx)}/features`, { body }),
      );
    },
  },
  {
    path: ['features', 'update'],
    summary: 'Update a feature',
    usage:
      'features update <featureId> (--file <patch.json|-> | --title | --description | --status | --specs <specs.json> …)',
    maxArgs: 1,
    flags: FEATURE_FLAGS,
    async run(ctx) {
      const featureId = requireArg(ctx, 0, 'featureId');
      const body = await featureBody(ctx, false);
      ctx.out.result(
        await ctx
          .api()
          .request(
            'PATCH',
            `${await projectPath(ctx)}/features/${seg(featureId)}`,
            { body },
          ),
      );
    },
  },
  {
    path: ['features', 'attach'],
    summary: 'Attach one picture to a feature as proof that it works',
    usage:
      'features attach <featureId> (--path <file> [--service <name>] | --browser-session <id>) [--description <text>]',
    details:
      'The picture is a file in the project sandbox (or, with --service, in a stack service), not on this\n' +
      'computer: Grow reads it there. PNG, JPEG or WebP, at most 5 MB, at most 60 files per feature.\n' +
      'Call it once per picture: each important screen or state, wide and narrow, each with its description.',
    maxArgs: 1,
    flags: {
      path: {
        type: 'string',
        description: 'Picture file inside the workspace',
      },
      service: {
        type: 'string',
        description: 'Stack service that holds the file (default: the sandbox)',
      },
      'sandbox-id': {
        type: 'string',
        description:
          "Read from this sandbox (a lease's workspace.sandboxId) instead of the project sandbox",
      },
      'browser-session': {
        type: 'string',
        description: 'Take the current page of this stack browser session',
      },
      description: {
        type: 'string',
        description:
          'What you did and what you saw, one short line for this feature only',
      },
    },
    async run(ctx) {
      const featureId = requireArg(ctx, 0, 'featureId');
      const body = featureImageBody(ctx);
      ctx.out.result(
        await ctx
          .api()
          .request<{ attachmentId?: string; fileName?: string; size?: number }>(
            'POST',
            `${await projectPath(ctx)}/features/${seg(featureId)}/images`,
            { body, timeoutMs: ATTACH_TIMEOUT_MS },
          ),
        (value) => {
          const image = (value ?? {}) as Record<string, unknown>;
          return `Attached ${String(image.fileName ?? 'the picture')} (${String(image.size ?? '?')} bytes) as ${String(image.attachmentId ?? '-')}.`;
        },
      );
    },
  },
  {
    path: ['plan'],
    summary: 'Show planning entities (roles, dashboards, pages, services, …)',
    usage: 'plan <entity> [--page <n>] [--limit <n>]',
    maxArgs: 1,
    flags: {
      page: { type: 'number', description: 'Page (from 1)' },
      limit: { type: 'number', description: 'Page size' },
    },
    async run(ctx) {
      const entity = requireArg(ctx, 0, 'entity');
      if (!/^[a-z][a-z0-9-_]{0,63}$/i.test(entity))
        throw usageError('Invalid entity name');
      const page = flagNumber(ctx.args.flags, 'page');
      const limit = flagNumber(ctx.args.flags, 'limit');
      for (const [name, value] of [
        ['page', page],
        ['limit', limit],
      ] as const) {
        if (value !== undefined && (!Number.isInteger(value) || value < 1))
          throw usageError(`--${name} must be a positive integer`);
      }
      ctx.out.result(
        await ctx
          .api()
          .request('GET', `${await projectPath(ctx)}/plan/${seg(entity)}`, {
            query: { page, limit },
          }),
      );
    },
  },
  {
    path: ['logo', 'set'],
    summary: 'Upload the project logo (png, svg or webp, ≤ 2 MB)',
    usage: 'logo set <file>',
    maxArgs: 1,
    async run(ctx) {
      const file = requireArg(ctx, 0, 'file');
      if (file === '-')
        throw usageError('Pass a file path so the type can be detected');
      const body = logoBody(file, await readBytesInput(ctx, file));
      const result = await ctx
        .api()
        .request('PUT', `${await projectPath(ctx)}/branding/logo`, { body });
      ctx.out.result(result ?? { updated: true }, () => 'Logo updated.');
    },
  },
];
