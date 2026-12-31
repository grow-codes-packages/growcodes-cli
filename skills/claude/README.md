# Grow Codes for Claude

Work on your Grow Codes projects from Claude Code: read and update the specification and features,
run the AI steps of your project's workflows (System Design, database design, code) in Claude
instead of on Grow's servers, operate the project stack and change code in the project sandbox or on
a stack service, without SSH.

## What it installs

- The `grow` MCP server (https://mcp.grow.codes/mcp). Claude asks you to sign in to Grow Codes with OAuth
  the first time a tool is used; on the consent screen you choose the projects and scopes Claude may use.
- Ten skills: `grow-prepare-harness`, `grow-project-basics`, `grow-brainstorm-specification`,
  `grow-work-next-step`, `grow-system-design`, `grow-database-design`, `grow-implement-code`,
  `grow-frontend-design`, `grow-stack-ops` and `grow-safety`.

## Use

Ask Claude to "work on the next step of my Grow project", or run `/grow-codes:grow-work-next-step`.
To have Claude pick up AI steps you start in User Panel, ask it to "listen for Grow work on my
project"; it waits for them, works the waiting jobs in parallel with sub-agents and keeps listening
until you say stop. To run many jobs at once (up to 20) with local agents, run
`growcodes listen --project <id>` in a terminal. When your specification is still thin, ask it to
brainstorm the specification with you first.
Set the project's AI executor to **My harness** in User Panel (project, Connect your AI) so its
workflow nodes wait for Claude.

When Claude needs a decision or your approval during a step, it asks in the question box of User
Panel, which shows on every page of the project, not in the Claude chat. Answer there; Claude does the rest of the work meanwhile and then waits
for you. Describing a new project stays a conversation in Claude.

Claude never publishes your project and never controls User Panel or any Grow website (no
computer use or browser automation): publishing, approvals and billing stay with you in User Panel. Every call is recorded in your
audit log (User Panel, Account, Audit log), and you can revoke the connection at any time.

Requires a Grow Codes plan with Grow Connect and acceptance of the
[Connected AI Harness Terms](https://grow.codes/legal/connected-ai-harness-terms). Privacy policy: https://grow.codes/privacy.

Skills pack v1.15.0.
