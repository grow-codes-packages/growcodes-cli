/**
 * Progress of a life signal: the same report as the `progress` argument of the
 * MCP tool `grow_heartbeat_node`, checked before it is sent. Grow ignores a
 * report it cannot use without an error, so a mistake would only show as empty
 * sub-steps in the User Panel (GRO-3421).
 */
import { z } from 'zod';
import { usageError } from '../errors.js';
import { progressKey } from './loop.js';

/** Largest report without `agents`, and largest `agents` list (JSON bytes). */
const REPORT_MAX_BYTES = 8_192;
const AGENTS_MAX_BYTES = 40_960;

/** Most reports in one file. */
const REPORTS_MAX = 100;

/** Longest `message`. */
const PROGRESS_MESSAGE_MAX = 240;

const key = z
  .string()
  .max(40)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
    'only letters, digits, ".", "_" and "-", starting with a letter or digit',
  );
const count = z.number().int().min(0).max(1_000_000).optional();
const note = z.string().max(160).nullable().optional();

/** Mirrors `heartbeatProgressSchema` of the Grow MCP server. */
const reportSchema = z.strictObject({
  message: z.string().trim().min(1).max(PROGRESS_MESSAGE_MAX),
  stage: z
    .enum(['plan', 'design', 'assemble', 'review', 'fix', 'done'])
    .optional(),
  done: count,
  total: count,
  unit: z.string().max(40).optional(),
  unitKey: key.optional(),
  items: z
    .array(
      z.strictObject({
        key,
        state: z.enum([
          'pending',
          'running',
          'done',
          'failed',
          'skipped',
          'blocked',
        ]),
        detail: note,
        reasonKind: z.enum(['work_left', 'blocked']).nullable().optional(),
        blockerCategory: z
          .enum([
            'credentials',
            'external_service',
            'browser_capacity',
            'access',
            'test_data',
            'owner_decision',
            'other',
          ])
          .nullable()
          .optional(),
        needed: note,
        ownerRequestIds: z.array(z.string().max(64)).max(5).optional(),
      }),
    )
    .max(20)
    .optional(),
  agents: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64),
        title: z.string().min(1).max(120),
        state: z.enum(['working', 'done', 'failed']),
        role: z.string().max(40).nullable().optional(),
        latest: z.string().max(120).nullable().optional(),
      }),
    )
    .max(30)
    .optional(),
});

/** One progress report. */
export type Progress = z.infer<typeof reportSchema>;

/** A report and the job it belongs to. */
export interface JobProgress {
  leaseId: string;
  progress: Progress;
}

/**
 * Text of a JSON file as Windows PowerShell writes it too: `>` and `Out-File`
 * write UTF-16, `Set-Content -Encoding UTF8` puts a byte order mark first.
 *
 * @param bytes - File content.
 */
export function decodeText(bytes: Buffer): string {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  return new TextDecoder(encoding).decode(bytes);
}

/**
 * Checks one report.
 *
 * @param value - Parsed JSON.
 * @param where - Start of an error message, e.g. `Progress`.
 */
function checkProgress(value: unknown, where: string): Progress {
  const parsed = reportSchema.safeParse(value);
  if (!parsed.success) {
    const problems = parsed.error.issues.slice(0, 3).map((issue) => {
      const at = issue.path
        .map((part) =>
          typeof part === 'number' ? `[${part}]` : `.${String(part)}`,
        )
        .join('')
        .replace(/^\./, '');
      return at ? `${at}: ${issue.message}` : issue.message;
    });
    throw usageError(`${where} is not valid: ${problems.join('; ')}`);
  }
  const { agents, items, ...rest } = parsed.data;
  const seen = new Set<string>();
  for (const item of items ?? []) {
    if (seen.has(item.key))
      throw usageError(`${where} is not valid: items has "${item.key}" twice`);
    seen.add(item.key);
  }
  if (Buffer.byteLength(JSON.stringify({ ...rest, items })) > REPORT_MAX_BYTES)
    throw usageError(
      `${where} is larger than ${REPORT_MAX_BYTES} bytes; shorten the details`,
    );
  if (Buffer.byteLength(JSON.stringify(agents ?? [])) > AGENTS_MAX_BYTES)
    throw usageError(
      `${where}: agents is larger than ${AGENTS_MAX_BYTES} bytes`,
    );
  return parsed.data;
}

/**
 * Reads the reports of a progress file: one report, or a list of reports for
 * several jobs or several units of one job. `leaseId` says which job a report
 * is for.
 *
 * @param text - JSON text.
 * @param leaseIds - Jobs of the command.
 * @param message - Message for a single report (`--message`).
 */
export function parseProgress(
  text: string,
  leaseIds: readonly string[],
  message?: string,
): JobProgress[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw usageError(`Progress is not valid JSON: ${(error as Error).message}`);
  }
  const list = Array.isArray(value) ? value : [value];
  if (message !== undefined && list.length !== 1)
    throw usageError('--message works only with one report in the file');
  if (list.length > REPORTS_MAX)
    throw usageError(`At most ${REPORTS_MAX} reports in one progress file`);
  const seen = new Set<string>();
  return list.map((entry: unknown, index) => {
    const where = Array.isArray(value) ? `Progress [${index}]` : 'Progress';
    if (!entry || typeof entry !== 'object' || Array.isArray(entry))
      throw usageError(`${where} must be a JSON object`);
    const { leaseId, ...rest } = entry as Record<string, unknown>;
    const progress = checkProgress(
      message === undefined ? rest : { ...rest, message },
      where,
    );
    if (leaseId !== undefined && !leaseIds.includes(leaseId as string))
      throw usageError(
        `${where}: leaseId ${JSON.stringify(leaseId)} is not one of the jobs of this command`,
      );
    // Grow would show the sub-steps under the unit of the first job.
    if (
      leaseId === undefined &&
      leaseIds.length > 1 &&
      (progress.items || progress.unitKey)
    )
      throw usageError(
        `${where} needs "leaseId": this command has several jobs, and the sub-steps belong to one of them`,
      );
    const job = (leaseId as string | undefined) ?? leaseIds[0];
    const id = progressKey({ leaseId: job, progress });
    if (seen.has(id))
      throw usageError(
        `${where}: there are two reports for the same job and unit`,
      );
    seen.add(id);
    return { leaseId: job, progress };
  });
}
