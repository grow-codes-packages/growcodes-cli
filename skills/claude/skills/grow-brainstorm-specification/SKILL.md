---
name: grow-brainstorm-specification
description: 'Build or deepen a Grow Codes project specification with the user. Call grow_review_specification before planning or starting steps; when the level is empty or thin, interview the user one topic at a time with options and examples, summarise and confirm, write the confirmed answers with grow_update_specification and grow_create_feature, then review again. Never invent facts the user did not confirm.'
---

<!-- Grow Codes skills pack v1.11.0. Generated from skills/src/skills/grow-brainstorm-specification.md by skills/scripts/build.mjs: edit the source, then run node skills/scripts/build.mjs. -->

# Brainstorm the project specification

Everything Grow Codes builds starts from the project specification: its summary, domains and facts,
and the features. A thin specification gives thin plans. Your job here is to help the user say what
they want, in their words, and to write down only what they confirmed. Follow the `grow-safety` skill
throughout.

## When

- Before you plan, design or start a project step, and when the user asks to describe or refine
  their idea.
- When `grow_project_status` shows an early project, or a step's output looks generic because the
  specification is short.
- In this chat, with the user who describes the project here, while no step runs.
- Not inside a claimed job: its instructions define the task. A question that comes up there goes to the
  owner through `grow_ask_owner`, never into this chat (the `grow-safety` skill).

## 1. Review

1. `grow_review_specification` with `projectId` (`growcodes spec review`). It returns `completeness`
   (0 to 100), `level` (`empty`, `thin`, `ok`, `rich`), `gaps` (`topic`, `why`), suggested
   `questions`, `counts` and `describeDone`. It is a fixed check, not an opinion: use it to choose
   what to ask.
2. `grow_get_specification` and `grow_list_features` (`growcodes spec get`, `growcodes features`):
   read what already exists so you never ask for something the user already wrote.
3. `ok` or `rich`: tell the user the score and the remaining gaps, and brainstorm only if they want
   to. `empty` or `thin`: offer a short interview ("About ten minutes, one topic at a time. Shall
   we?").

## 2. Interview, one topic at a time

Go through the topics in `gaps` (in that order), then any the user wants to add. The eight topics:

| Topic                                   | Ask about                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------- |
| Problem and audience                    | What problem, for whom, why now; who pays and who uses it                       |
| Core features                           | The few things a user must be able to do in the first version                   |
| User roles                              | Kinds of users (visitor, customer, staff, admin) and what each may do           |
| Data and integrations                   | Main records it keeps; services it connects to (payments, email, maps, login)   |
| Platforms                               | Web, mobile web, iOS, Android, desktop; languages; offline needs                |
| Monetization                            | Free, subscription, one-off, marketplace fee, ads, none yet                     |
| Constraints (compliance, region, scale) | Regulated data (health, payments, children), countries or regions, expected use |
| Success metrics                         | How the user will know it works: sign-ups, orders, time saved, retention        |

For each topic:

- Ask **one** short question. Offer two to four concrete options or examples that fit what the user
  already said (for example: "Who signs in? a) only your staff, b) your customers too, c) anyone
  with an invite"), and always allow "something else" and "not sure yet".
- Use the review's `questions` when they fit; reword them for this user.
- Keep their words. Ask a follow-up only when the answer is ambiguous or contradicts an earlier one.
- "Not sure yet" is a valid answer: record it as an open question, do not fill it in.
- After a few topics, or when the user wants to stop, summarise what you heard as short bullet
  points per topic and ask: "Is this right? Anything to change?" Correct it until they confirm.

## 3. Write what was confirmed

Only after the user confirmed the summary:

- `grow_update_specification` (`growcodes spec set`): improve the summary, and add domains and facts
  for the confirmed answers. Keep the owner's existing wording; add or change only what the
  interview covered. Read the specification back and show the user what changed.
- `grow_create_feature` (`growcodes features create`) for each confirmed core capability, with a
  testable spec: a trigger or condition and an observable result. Check `grow_list_features` first
  and update (`grow_update_feature`) instead of duplicating.
- Open questions stay open: list them for the user, do not write guesses.

## 4. Review again

Call `grow_review_specification` again and tell the user the new `completeness` and `level`. If
important gaps remain and the user has time, go back to section 2 for those topics only. Stop when
the level is `ok` or `rich`, or when the user says it is enough.

If `describeDone` is still `false`, the Describe phase of the project journey is open. Use only what
the server offers a harness for it; when it says the harness cannot complete it, ask the user to
finish Describe in User Panel. Never open or drive User Panel yourself.

## Rules

- Never invent facts, numbers, prices, limits, markets, competitors or legal requirements the user
  did not confirm. Examples you offered are not answers until the user picks one.
- Never overwrite the user's own text with your rewording without asking.
- One topic per message; do not send a questionnaire.
- Answers are the user's project data: do not send them anywhere else.
