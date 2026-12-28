/**
 * Questions of a claimed job to the project owner: `workflow ask`, `workflow
 * answers` and `workflow withdraw`. The owner answers in the User Panel.
 */
import { flagBool, flagList, flagNumber, flagString } from '../args.js';
import { usageError } from '../errors.js';
import {
  ConnectionMonitor,
  describeConnection,
  isOutage,
  reconnectDelay,
} from '../listen/connection.js';
import { answerText } from '../listen/owner-questions.js';
import {
  HARNESS_OWNER_QUESTION_LIMITS,
  HARNESS_WAIT_FOR_ANSWERS_SECONDS,
  type HarnessAskOwnerRequest,
  type HarnessAskOwnerResult,
  type HarnessOwnerQuestion,
  type HarnessOwnerQuestionOption,
  type HarnessWaitForAnswersResult,
  type HarnessWithdrawQuestionResult,
} from '../wire-types.js';
import {
  FILE_FLAG,
  parseJson,
  readTextInput,
  requireArg,
  seg,
} from './helpers.js';
import type { CommandContext, CommandDef } from './types.js';
import { WAIT_MIN_PAUSE_MS, nodesPath } from './workflow.js';

/** Ids the owner's choices may have. */
const OPTION_ID = /^[a-z0-9_-]+$/;

/**
 * Parses `--option "id=Label"`.
 *
 * @param value - Flag value.
 */
export function parseOption(value: string): HarnessOwnerQuestionOption {
  const at = value.indexOf('=');
  const id = value.slice(0, at).trim();
  const label = value.slice(at + 1).trim();
  if (at < 0 || !OPTION_ID.test(id) || !label)
    throw usageError(
      `--option must be "id=Label" with an id of lower case letters, digits, - and _ (got "${value}")`,
    );
  return { id, label };
}

/**
 * Builds the question from `--file` and the flags; flags win.
 *
 * @param ctx - Command context.
 */
async function askBody(ctx: CommandContext): Promise<HarnessAskOwnerRequest> {
  const { flags } = ctx.args;
  const file = flagString(flags, 'file');
  let body: Partial<HarnessAskOwnerRequest> = {};
  if (file !== undefined) {
    const value = parseJson(
      await readTextInput(ctx, file, 'the question'),
      'The question',
    );
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw usageError('The question must be a JSON object');
    body = value as Partial<HarnessAskOwnerRequest>;
  }
  const options = flagList(flags, 'option').map(parseOption);
  const recommend = flagString(flags, 'recommend');
  body = {
    ...body,
    question: flagString(flags, 'question') ?? body.question,
    reason: flagString(flags, 'reason') ?? body.reason,
    ...(flagBool(flags, 'approval') ? { kind: 'approval' } : {}),
    ...(options.length ? { options } : {}),
    ...(recommend === undefined ? {} : { recommendedOptionId: recommend }),
  };
  const { question, reason } = body;
  if (typeof question !== 'string' || !question.trim())
    throw usageError('Provide --question');
  if (typeof reason !== 'string' || !reason.trim())
    throw usageError('Provide --reason: why you ask and what depends on it');
  const choices = body.options ?? [];
  if (!Array.isArray(choices)) throw usageError('"options" must be an array');
  if (body.kind === 'approval') {
    if (choices.length)
      throw usageError(
        'An approval has no --option: the owner allows or refuses it',
      );
  } else {
    const max = HARNESS_OWNER_QUESTION_LIMITS.options;
    if (choices.length === 1 || choices.length > max)
      throw usageError(`Give no --option or 2 to ${max}`);
    const recommended = body.recommendedOptionId;
    if (recommended && !choices.some((option) => option?.id === recommended))
      throw usageError(`--recommend must be the id of an --option`);
  }
  return { ...body, question, reason };
}

/**
 * One question as text.
 *
 * @param question - Question.
 */
function describeQuestion(question: HarnessOwnerQuestion): string {
  const answer = answerText(question);
  return [
    `[${question.status}] ${question.questionId}${question.mine === false ? ' (another job of this step)' : ''}: ${question.question}`,
    ...(answer ? [`  Answer: ${answer}`] : []),
  ].join('\n');
}

/**
 * Text of an answers result.
 *
 * @param leaseId - Job.
 * @param value - Result.
 */
function renderAnswers(leaseId: string, value: unknown): string {
  const result = (value ?? {}) as Partial<HarnessWaitForAnswersResult> & {
    connected?: boolean;
  };
  if (result.connected === false)
    return `Grow cannot be reached right now, for example because it restarts for a new version. Your questions stay open. Wait again with: growcodes workflow answers ${leaseId}`;
  const questions = result.questions ?? [];
  const open = result.openCount ?? 0;
  return [
    ...(questions.length
      ? questions.map(describeQuestion)
      : ['This job asked nothing.']),
    ...(open
      ? [
          '',
          `${open} question(s) wait for the owner in the User Panel. Wait again with: growcodes workflow answers ${leaseId}`,
        ]
      : []),
  ].join('\n');
}

/** Commands for questions to the project owner. */
export const ownerQuestionCommands: CommandDef[] = [
  {
    path: ['workflow', 'ask'],
    summary: 'Ask the project owner a question about a job you hold',
    usage:
      'workflow ask <leaseId> --question <text> --reason <text> [--option "id=Label"]... [--recommend <id>] [--approval] [--file <question.json|->]',
    maxArgs: 1,
    details:
      'The question shows in the question box of the User Panel, on every page of the project, and the owner\n' +
      'answers there. Finish what does not depend on the answer, then wait for it with\n' +
      '`growcodes workflow answers <leaseId> --loop`.\n' +
      'A job with an open question cannot be submitted. Asking the same again returns the first question.\n' +
      '--file: a JSON object {question, reason, kind?, options?: [{id, label, description?}],\n' +
      'recommendedOptionId?, recommendationReason?}; flags win. Never ask for passwords, keys or tokens.',
    flags: {
      question: {
        type: 'string',
        description: 'One question in plain words',
      },
      reason: {
        type: 'string',
        description: 'Why you ask and what depends on the answer',
      },
      option: {
        type: 'list',
        description:
          'A choice as "id=Label" (repeat it, 2-6; own words are always possible)',
      },
      recommend: {
        type: 'string',
        description: 'Id of the choice you recommend',
      },
      approval: {
        type: 'boolean',
        description: 'Ask to allow one exact action (approve or refuse)',
      },
      ...FILE_FLAG,
    },
    async run(ctx) {
      const leaseId = requireArg(ctx, 0, 'leaseId');
      const body = await askBody(ctx);
      const result = await ctx
        .api()
        .request<HarnessAskOwnerResult>(
          'POST',
          await nodesPath(ctx, `${seg(leaseId)}/questions`),
          { body },
        );
      ctx.out.result(result, () =>
        [
          result.existing
            ? 'This question was asked before.'
            : 'Asked. The owner answers in the User Panel.',
          describeQuestion(result.question),
          ...(result.question.status === 'open'
            ? [
                '',
                `Wait for the answer with: growcodes workflow answers ${leaseId} --loop`,
              ]
            : []),
        ].join('\n'),
      );
    },
  },
  {
    path: ['workflow', 'answers'],
    summary:
      'Show or wait for the answers of the project owner (--loop: until one arrives)',
    usage: 'workflow answers <leaseId> [--timeout <seconds>] [--loop]',
    maxArgs: 1,
    details:
      'Returns at once when there is a new answer or no question is open, else when the next answer comes or\n' +
      `after --timeout seconds (${HARNESS_WAIT_FOR_ANSWERS_SECONDS.min}-${HARNESS_WAIT_FOR_ANSWERS_SECONDS.max}, default ${HARNESS_WAIT_FOR_ANSWERS_SECONDS.default}; 0 does not wait). With --loop it waits until an answer\n` +
      'arrives or no question is open, also while Grow restarts or the network is away: it connects again by\n' +
      'itself. Every wait also keeps the job alive.',
    flags: {
      timeout: {
        type: 'number',
        description: `Seconds per wait (${HARNESS_WAIT_FOR_ANSWERS_SECONDS.min}-${HARNESS_WAIT_FOR_ANSWERS_SECONDS.max}, default ${HARNESS_WAIT_FOR_ANSWERS_SECONDS.default})`,
      },
      loop: {
        type: 'boolean',
        description: 'Keep waiting until an answer arrives',
      },
    },
    async run(ctx) {
      const leaseId = requireArg(ctx, 0, 'leaseId');
      const { min, max, default: standard } = HARNESS_WAIT_FOR_ANSWERS_SECONDS;
      const timeoutSeconds = flagNumber(ctx.args.flags, 'timeout') ?? standard;
      if (
        !Number.isInteger(timeoutSeconds) ||
        timeoutSeconds < min ||
        timeoutSeconds > max
      )
        throw usageError(
          `--timeout must be a whole number of seconds from ${min} to ${max}`,
        );
      const loop = flagBool(ctx.args.flags, 'loop');
      const path = await nodesPath(ctx, `${seg(leaseId)}/questions/wait`);
      const monitor = new ConnectionMonitor((name, data) =>
        ctx.out.info(describeConnection(name, data)),
      );
      const deadline = ctx.rt.now() + timeoutSeconds * 1000;
      let waits = 0;
      let failures = 0;
      for (;;) {
        const started = ctx.rt.now();
        // Without --loop a new try only gets the time that is left.
        const seconds = loop
          ? timeoutSeconds
          : Math.max(min, Math.ceil((deadline - started) / 1000));
        let result: HarnessWaitForAnswersResult;
        try {
          result = await ctx
            .api()
            .request<HarnessWaitForAnswersResult>('POST', path, {
              body: { timeoutSeconds: seconds },
              // The server holds the request for up to that long.
              timeoutMs: (seconds + 30) * 1000,
            });
        } catch (error) {
          if (!isOutage(error)) throw error;
          monitor.failed(error);
          const pause = reconnectDelay(failures, Math.random, error);
          failures += 1;
          if (!loop && ctx.rt.now() + pause >= deadline) {
            // No question list and no count: nobody knows them now.
            ctx.out.result({ timedOut: true, connected: false }, (value) =>
              renderAnswers(leaseId, value),
            );
            return;
          }
          await ctx.rt.sleep(pause);
          continue;
        }
        monitor.answered();
        failures = 0;
        waits += 1;
        if (!loop || !result?.timedOut || !result.openCount) {
          ctx.out.result(result, (value) => renderAnswers(leaseId, value));
          return;
        }
        ctx.out.info(
          `No answer yet after ${waits} wait(s) (${result.openCount} open question(s)); waiting again. Ctrl+C stops.`,
        );
        const elapsed = ctx.rt.now() - started;
        if (elapsed < WAIT_MIN_PAUSE_MS)
          await ctx.rt.sleep(WAIT_MIN_PAUSE_MS - elapsed);
      }
    },
  },
  {
    path: ['workflow', 'withdraw'],
    summary: 'Take back a question the job does not need any more',
    usage: 'workflow withdraw <leaseId> <questionId> --reason <text>',
    maxArgs: 2,
    flags: {
      reason: {
        type: 'string',
        description: 'Why the answer is not needed any more',
      },
    },
    async run(ctx) {
      const leaseId = requireArg(ctx, 0, 'leaseId');
      const questionId = requireArg(ctx, 1, 'questionId');
      const reason = flagString(ctx.args.flags, 'reason');
      if (!reason?.trim()) throw usageError('Provide --reason');
      const result = await ctx
        .api()
        .request<HarnessWithdrawQuestionResult>(
          'POST',
          await nodesPath(
            ctx,
            `${seg(leaseId)}/questions/${seg(questionId)}/withdraw`,
          ),
          { body: { reason } },
        );
      ctx.out.result(result, () => `Took back question ${questionId}.`);
    },
  },
];
