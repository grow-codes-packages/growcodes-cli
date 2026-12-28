/**
 * Questions of a job to the project owner: how an answer reads as text, and
 * the check that finds a question an agent wrote in its own chat, where
 * nobody reads it.
 */
import type { HarnessOwnerQuestion } from '../wire-types.js';

/** Why the agent of a job is started again, and what it has to know. */
export interface AgentFollowUp {
  reason: 'answered' | 'question_in_chat';
  /** Questions of the job with their answers. */
  questions: HarnessOwnerQuestion[];
  /** Last message of the agent that ended. */
  lastMessage: string | null;
}

/** Characters of the last message a restarted agent gets. */
const LAST_MESSAGE_MAX_CHARS = 4000;

/** A line that ends with a question mark (Latin, Arabic, full width). */
const QUESTION_LINE = /[?？؟]["'”’»)\]*_`]*$/;

/** A choice in a list: `- a`, `1. a`, `B) a`. */
const LIST_ITEM = /^(?:[-*+•]|\(?[A-Za-z0-9]{1,2}[.):])\s+/;

/** Closing lines that ask for an answer without a question mark. */
const ASKS_FOR_ANSWER =
  /\b(?:please (?:answer|reply|confirm|choose|pick|decide|tell me|let me know|advise|approve)|(?:let me know|tell me) (?:which|whether|what|how|your)|reply with|waiting for (?:your|the owner['’]s) (?:answer|reply|approval|decision|confirmation|choice|input))\b/i;

/**
 * Whether a final message asks the user something. It looks at the end only:
 * the last line is a question, a list of choices follows a question, or the
 * last line asks for an answer. Headings and code blocks do not count. The
 * caller leaves out output that is JSON.
 *
 * @param text - Final message of an agent.
 */
export function endsWithQuestion(text: string): boolean {
  const lines = text
    .replace(/```[\s\S]*?(?:```|$)/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const last = lines.at(-1);
  if (!last) return false;
  /** Whether a line is a question and not a heading. */
  const asks = (line: string): boolean =>
    QUESTION_LINE.test(line) && !line.startsWith('#');
  if (asks(last) || ASKS_FOR_ANSWER.test(last)) return true;
  const beforeChoices = lines.findLast((line) => !LIST_ITEM.test(line));
  return beforeChoices !== undefined && asks(beforeChoices);
}

/**
 * The owner's answer in one line, or null while there is none.
 *
 * @param question - Question.
 */
export function answerText(question: HarnessOwnerQuestion): string | null {
  const { answer } = question;
  if (!answer) return null;
  const choice = answer.optionId
    ? `${answer.optionLabel ?? answer.optionId} (${answer.optionId})`
    : null;
  const words = answer.text?.trim().replace(/\s*\r?\n\s*/g, ' / ');
  return [choice, words].filter(Boolean).join('. Note: ') || null;
}

/**
 * Prompt section with the answers of the owner; empty when there are none.
 *
 * @param questions - Questions of the job and earlier decisions of the step.
 */
export function answersSection(
  questions: readonly HarnessOwnerQuestion[],
): string[] {
  const answered = questions.filter((q) => answerText(q) !== null);
  if (answered.length === 0) return [];
  return [
    '## Answers of the project owner',
    '',
    "They are the owner's word: follow them and never ask the same again. An approval counts only",
    'for the one action it names.',
    '',
    ...answered.flatMap((q) => [
      `- ${q.kind === 'approval' ? 'Approval' : 'Question'}${q.mine ? '' : ' (from another job of this step)'}: ${q.question}`,
      `  Answer: ${answerText(q)}`,
    ]),
    '',
  ];
}

/**
 * Prompt section for an agent that continues a job another agent began.
 *
 * @param followUp - Why it is started again.
 */
export function followUpSection(followUp: AgentFollowUp): string[] {
  const { lastMessage } = followUp;
  return [
    '## This job goes on',
    '',
    ...(followUp.reason === 'answered'
      ? [
          'The agent before you asked the project owner and ended. Now no question is open any more: finish',
          'the job.',
        ]
      : [
          'The agent before you ended with a question in its own chat, where nobody reads it. If the job',
          'needs the answer, ask it now with `grow_ask_owner` and wait with `grow_get_owner_answers`. If',
          'not, decide yourself, finish the job and submit the output with `grow_submit_node_output`.',
        ]),
    'What that agent saved with the Grow tools is still there: check it before you do work again.',
    ...(lastMessage
      ? [
          'Its last message:',
          '',
          ...lastMessage
            .slice(0, LAST_MESSAGE_MAX_CHARS)
            .split(/\r?\n/)
            .map((line) => `> ${line}`),
        ]
      : []),
    '',
  ];
}
