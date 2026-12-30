# Changelog

All notable changes to `@grow-codes/cli` and the Grow Codes skills pack are documented here. The
format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/) (before `1.0.0`, a minor release may change behaviour).

## [Unreleased]

## [0.11.0] - 2026-12-30

### Added

- `memory list`, `memory get`, `memory create`, `memory update` and `memory delete` let people and agents
  share project notes, images and videos. Edits and deletions check the version that was read. These
  commands need a Grow release with Project Memory (GRO-3496).
- Skills pack 1.14.0 teaches connected AI apps to read, save and safely update shared Project Memory, to find
  project tests with `grow_list_project_tests` and link them to a feature with `grow_set_feature_tests`
  during a claimed job (GRO-3511), and to use saved test logins of the project with
  `grow_list_project_test_accounts` and `grow_get_project_test_account_credentials` (GRO-4098). These tools
  need Grow 2.1.0 or later.

## [0.10.0] - 2026-12-29

### Added

- `workflow heartbeat <leaseId> … --loop`: one silent command keeps the jobs of a project alive, so an AI app
  needs no timer for each life signal (GRO-3415). It ends by itself when the jobs end, when the app that started
  it is gone, and after 30 minutes without a sign of work.
- `workflow heartbeat` takes several jobs, and progress for the User Panel with `--message` and
  `--progress-file` (GRO-3421). Before, no CLI command could send the sub-steps of a dashboard.
- `workflow held`: the jobs this connection holds now, in all projects, for a new chat that goes on with them
  (GRO-3415).
- `features attach <featureId> --path <file> [--service <name>]` attaches a picture to a feature as proof
  that it works (GRO-3353). Grow reads the picture from the sandbox or the stack service, or takes the
  current page of a stack browser session (`--browser-session <id>`), so no image data passes through the
  AI app. It needs a Grow release that has the matching tools.
- `workflow ask`, `workflow answers` and `workflow withdraw`: ask the project owner about a claimed job
  (GRO-3384). The question shows in the User Panel, the owner answers there, and the job goes on with the
  answer. It needs a Grow release that has the questions.
- Skills pack 1.9.0: the section "Prove a feature with a picture" and the tools `grow_attach_feature_image`,
  `grow_list_feature_images` and `grow_remove_feature_image`.
- Skills pack 1.10.0: the rule for questions to the project owner and the tools `grow_ask_owner`,
  `grow_get_owner_answers` and `grow_withdraw_owner_question` (GRO-3384).
- `features context`, `features memory`, `features comments` and `features comment`: read what people and AI
  agents know about a feature, keep its memory up to date and add comments (GRO-3412). A save of the memory
  names the version it is based on, so nobody overwrites the text of somebody else. They need a Grow release
  that has feature memory and comments.
- `features image <featureId> <attachmentId> --out <path>` saves a picture of a feature as a file that an AI
  app can look at (GRO-3412). A high page comes as up to 4 files.
- Skills pack 1.11.0: agents read the memory, comments and pictures of a feature first, attach a picture of
  each important screen or state, and leave notes at the end. New tools: `grow_view_feature_image`,
  `grow_get_feature_context`, `grow_update_feature_memory`, `grow_list_feature_comments` and
  `grow_add_feature_comment` (GRO-3412).
- Skills pack 1.12.0: agents read the documents, videos and other files of a feature and can attach files up to
  100 MB. New tools: `grow_list_feature_files`, `grow_attach_feature_file`, `grow_read_feature_file`,
  `grow_save_feature_file` and `grow_remove_feature_file` (GRO-3447). They need a Grow release that has them.

### Changed

- A feature can hold 60 files instead of 20 (GRO-3412); the help of `features attach` says so and asks for one
  call per picture.
- Agents of `growcodes listen` ask the project owner in the User Panel, for decisions and approvals, and never
  in their own chat (GRO-3384). The question tool of Claude Code is off for them, also with `--agent-args`.
- A `growcodes listen` job that waits for the owner's answer is shown as such and takes no slot. When its agent
  has ended, the listener keeps the job and starts an agent again with the answer. The first Ctrl+C releases
  waiting jobs.

### Fixed

- `growcodes listen` no longer submits a question as the result of a job (GRO-3384). It starts the agent once
  more so that it asks in the User Panel, and fails the job after a second time.
- Waiting for the owner's answer survives a restart of Grow (GRO-3384), like waiting for work since 0.9.4:
  `workflow answers --loop` connects again without a limit, without `--loop` it says "wait again" (exit code 0,
  `"connected": false` with `--json`), and a cut-off `grow_get_owner_answers` tells the agent to call it again.
- `growcodes listen` keeps a job whose agent ended while Grow restarts. It gave the job up after 2 seconds, and
  could start the agent of a waiting job again without the answer when a proxy answered 404.
- A call refused with HTTP 429 shows the reason the server gives, for example that Grow could not check the limits
  and no limit was reached, instead of only "Rate limited" (GRO-3407).

## [0.9.4] - 2026-12-28

### Fixed

- Waiting for work survives a restart of Grow, for example a release (GRO-3389). `workflow wait --loop`
  ended with a network error after a few seconds without a server, so nobody listened any more. It and
  `growcodes listen` now keep trying without a limit, with random pauses that grow from 1 to 30 seconds,
  and take work that was opened in between. They say once that the connection is lost and once that it is
  back; before, `listen` printed an error every 2 seconds.
- A refusal ends the waiting at once with its reason: signed out, no rights, wrong project, version too
  old. `listen` repeated some of them without end. The wait time of a "too many requests" answer is
  respected.
- A server that is away while the sign-in key is renewed no longer counts as "Your login expired".
- `growcodes mcp` answers a call whose connection broke; the AI app waited for it until its own time
  limit. A cut-off `grow_wait_for_work` tells the agent to call it again.
- `growcodes login` keeps waiting for the approval while the server is away.

### Changed

- `workflow wait` without `--loop` says "wait again" (exit code 0, `"connected": false` with `--json`)
  instead of failing when Grow cannot be reached.
- `growcodes listen --json` has the events `connection_lost` and `connection_back`. `listening` is
  reported once, not after every new connection.

## [0.9.3] - 2026-12-28

### Fixed

- `workflow call-tool` and `workspace|stack-vm exec` with a `--timeout` above 120 s get their real answer
  when they take minutes (GRO-3321). `call-tool` gave up after 60 s, and Cloudflare ends a request that
  is silent for about two minutes. Both now use the event stream of the Grow MCP server, and a plain
  request when the stream is not available.
- `growcodes mcp` opens a new session by itself when the Grow server no longer knows the old one, for
  example after a release of Grow, and repeats the message that was refused (GRO-3340). Before, every
  later call of that agent failed with "Session not found" until its app was started again.

### Changed

- A write or command without an answer fails with the code `no_answer` (before: `network_error`, or the
  HTML page of the proxy). The text says that the call may still run and to check its effect before it is
  repeated.

## [0.9.2] - 2026-12-27

### Changed

- `growcodes listen` runs at most 20 local agents at once (before: 80). A higher `--concurrency` is
  lowered to 20 with a note, so existing commands keep working. The default stays 8 (GRO-3310).
- Skills pack 1.8.0: Codex is set up for 20 agents per chat instead of 16, a chat starts at most 20
  sub-agents, and the skills say when to use fewer.

## [0.9.1] - 2026-12-27

### Fixed

- `growcodes mcp` ends when the AI app that started it is gone (GRO-3306). It kept running after its app
  or agent had ended, so many agents over a long time filled the computer's memory. It now stops when
  the app closes stdin or stdout, on Ctrl+C and on SIGTERM: running requests get up to 10 seconds, the
  session on the server is ended, and a sign-in key that is being renewed is saved first.
- `growcodes listen` on Windows also ends the programs an agent started when it stops the agent.

## [0.9.0] - 2026-12-27

### Added

- `workspace exec|put` and `stack-vm exec|put` take `--timing`: one line on stderr says how long the call
  waited (queue), travelled (transport) and ran (command). `--json` always includes `timing` when the
  server sends it.
- Errors of the Platform API show their trace ID (`Trace ID: …`; `error.traceId` with `--json`, `traceId`
  in the events of `growcodes listen`). Send it to support with the time and the command. Servers that
  do not send one work as before.
- `grow-implement-code` (skills) explains `timing` and the trace ID.

### Fixed

- The CLI is no longer signed out while it works (GRO-3280). When several `growcodes` processes shared
  one sign-in and one of them could not save or read the renewed key (locked keychain, sandboxed agent,
  slow computer), another one could present the old key and the server ended the connection. Now:
  - saved sign-ins carry their save time, the newest one wins, and every write is read back;
  - a process that cannot read the saved sign-in never renews with a key from memory;
  - a renewed key that cannot be saved stays in use instead of being lost;
  - the renewal lock stays with a slow process and is never removed by another one;
  - work goes on with a key that is still valid when a renewal fails for a passing reason.
- `growcodes login` in another terminal is picked up by running processes.
- Help texts, README and skills name the real limits of `exec`: a sandbox command ends after 280 s and
  keeps the first 128 KB of each output stream, a command on a stack service ends after 600 s and keeps
  the last 64 KB. The limits themselves did not change.

## [0.8.0] - 2026-12-24

### Changed

- Skills pack 1.7.0: a connected AI app may restart a service, stop and start the development stack and
  install packages without asking when its work needs it (GRO-2315). The lead agent does it, once for
  all waiting changes, and starts the stack again after a stop. `confirm: true` (CLI: `--yes`) is still
  needed. Deleting files or data, `git push`, and stopping or failing a workflow run still need the
  user's yes; publishing and production stay unavailable.
- `grow-work-next-step`: an agent that uses its own sub-agents creates one Grow sub-task for each and
  lets that sub-agent claim it, so the user can see them.
- `growcodes listen` tells its agents the same: restart, stop or start the development stack when the
  job needs it and never wait for an approval. A sub-task leaves stopping the stack to the parent job.

## [0.7.0] - 2026-12-19

### Added

- `growcodes listen` starts Codex and Claude Code with the reasoning effort the project owner chose in
  Grow, for each job (`requestedEffort` of the job's instructions). The level is lowered when the
  model or the installed version does not support it, an effort in `--agent-args` wins, and custom
  agents get `GROW_REQUESTED_EFFORT`. The `started` event shows `effort` and `requestedEffort`.
- `growcodes workflow subtasks create` accepts an optional `agentRole` per sub-task: the role the
  instructions name for that worker, so Grow can ask for that role's effort. It grants nothing else.
- Skills pack 1.6.0: `grow-work-next-step` explains `requestedEffort` for sub-agents and `agentRole`
  for sub-tasks, and `grow-prepare-harness` explains the effort of `growcodes listen`.

### Changed

- Service commands automatically wait for the development stack when Grow confirms the operation
  has not started yet.
- The `grow-stack-ops` skill explains how to wait for a claimed step's automatic stack start,
  retry pending service work and report a failed start. Stop and restart still require confirmation.

## [0.6.0] - 2026-12-09

### Added

- Skills pack 1.5.0: new `grow-frontend-design` skill for building or redesigning a project's UI. It
  grounds the look in the project's subject and Design settings, plans a small token set, checks it
  against common AI-design clichés, locks it in `DESIGN.md` and the selected UI framework's theme (where
  tokens live for shadcn/ui, MUI, Chakra UI, Mantine, Ant Design, Radix Themes, daisyUI, Vuetify, Quasar,
  Angular Material and Bootstrap, plus the icon pack import patterns), gives page patterns for app shells,
  dashboards, tables, detail pages, forms, settings, auth, pricing and landing pages and their states,
  and ends with a screenshot review at 1440, 768 and 390 px scored against a 10-criterion rubric (pass at
  40 of 50) with a fix loop. Adapted from Anthropic's Apache-2.0 `frontend-design` skill (see `NOTICE`).
  `grow-project-basics`, the Codex `AGENTS.md` block and the Claude plugin README point to it.

## [0.5.0] - 2026-12-09

### Added

- One line installs growcodes and connects your AI app: the installers download a private, checksum
  verified Node.js 22 when Node.js is missing or too old (no admin rights), and run
  `growcodes setup --client <app> --yes` when `GROWCODES_SETUP` is `claude`, `codex`, `antigravity`
  or `auto`. No config file has to be edited by hand.
- Claude Code: when the `claude` command cannot be run (not installed as a CLI, or a Windows `.cmd`
  shim), `connect claude` / `setup` writes the Grow server into `~/.claude.json` itself, so Claude
  Code and the Code tab of Claude Desktop pick it up.
- `growcodes update` says to run the installer again when growcodes uses its private Node.js.

### Changed

- Antigravity 2: the MCP server goes into `~/.gemini/config/mcp_config.json` (was
  `~/.gemini/antigravity/mcp_config.json`, which Antigravity no longer reads), the Grow skills into
  `~/.gemini/config/skills/` and the always-on `grow-safety` rule into `~/.gemini/config/rules/`.
  `--workspace <dir>` uses `<dir>/.agents/`. The old Grow block in `~/.gemini/GEMINI.md` is removed
  and leftover old files are pointed out.
- Skills pack 1.4.3: Antigravity gets skills (`.agents/skills/<name>/SKILL.md`) instead of the
  deprecated workflows and model-decided rules; the prepare skill no longer asks users to install
  Node.js first.
- Windows installer: runs `npm.cmd`, removes the `growcodes.ps1` shim that the default execution
  policy blocks, and no longer leaks its settings into the PowerShell window.

## [0.4.2] - 2026-12-08

### Changed

- Skills pack 1.4.2: listening mode no longer asks "keep listening?" while the project has an active
  run (including a run waiting for you in User Panel) or after you said to listen until you say stop;
  it asks once after 10 empty waits only when nothing is running.

## [0.4.1] - 2026-12-08

### Changed

- Skills pack 1.4.1: listening mode hands each claimed step to its own sub-agent (Codex
  `spawn_agent`, Claude Code `Task`) up to the app's sub-agent limit, and the prepare skill explains
  how to turn on Codex sub-agents (`[features.multi_agent_v2]` with 16 threads) so one Codex chat
  works up to 16 steps at once without a terminal.

### Fixed

- Windows: the login refresh lock no longer fails with `EPERM` when another `growcodes` process is
  removing the lock file at the same moment (many `growcodes listen` workers).

## [0.4.0] - 2026-12-08

### Added

- `growcodes listen [--project <id> | --all] [--concurrency 1-80] [--agent codex|claude|custom] [--exec "<cmd>"] [--agent-args "<flags>"] [--model <name>] [--workdir <dir>] [--once] [--keep-files] [--dry-run] [--json]`:
  receives Grow AI work over a live event stream (`GET /api/v1/platform/harness/events`,
  server-sent events; reconnects with jittered backoff from 1 to 30 seconds, refreshes the login
  before reconnecting, falls back to the `nodes/wait` long-poll when the stream is not available),
  claims waiting leases in one batch up to the free slots (`claim-batch`), and starts one local
  agent per lease (`codex exec --json`, `claude -p --output-format stream-json`, or a custom command
  with the prompt on stdin and `GROW_LEASE_ID`, `GROW_PROJECT_ID`, `GROW_API_URL`, `GROW_MCP_URL`).
  Agents reach Grow through `growcodes mcp`. One batch heartbeat (`heartbeat-batch`) keeps every
  running lease alive; an agent whose lease was cancelled, expired or taken back is stopped; a lease
  whose agent exited without submitting is failed with the exit code and a redacted stderr tail.
  Session heartbeats report `capacity` and `busy`. Ctrl+C stops claiming and lets running agents
  finish; a second Ctrl+C stops them and releases their leases. Live status line in a terminal,
  JSON lines with `--json`.
  Agents run without prompts but confined: Codex with `-s workspace-write`,
  `approval_policy='never'`, the job folder trusted for that run and the Grow MCP tools approved;
  Claude Code with `--permission-mode dontAsk` and only `mcp__grow__*` plus Read/Edit/Write under
  the job folder allowed. `--agent-args "<flags>"` replaces these permission flags. Swarm sub-tasks
  are claimed first (by lease id) and regular leases use at most
  `concurrency - ceil(concurrency / 4)` slots, so parents waiting on sub-tasks cannot fill every
  slot (`--concurrency 1`: the one slot takes either kind).
- `growcodes workflow subtasks create <leaseId> --file <json|->` and
  `growcodes workflow subtasks list <leaseId>`: split a swarm lease into sub-tasks (at most 80 per
  call) and read their state and accepted outputs.
- Skills pack 1.4.0:
  - `grow-work-next-step`: listening mode works every waiting lease in parallel (claim the batch
    with `grow_claim_nodes`, one sub-agent per lease, one `grow_heartbeat_nodes` call for all, or
    `growcodes listen` for many jobs); new section on swarm leases and sub-tasks
    (`grow_create_subtasks`, `grow_list_subtasks`).
  - `grow-prepare-harness`: new section "Run many jobs at once: `growcodes listen`".
  - `grow-project-basics`, the Codex `AGENTS.md` block and the Claude plugin README point to it.
- Harness contract snapshot v1.4: the MCP tools `grow_claim_nodes`, `grow_heartbeat_nodes`,
  `grow_create_subtasks` and `grow_list_subtasks` (51 tools), `HARNESS_MAX_PARALLEL_LEASES` (80),
  the event stream (`HARNESS_EVENT_STREAM` and the `ready`, `snapshot`, `lease`, `run` payloads),
  batch claim and heartbeat, the paged lease list, sub-tasks, `runtime` on leases, `capacity` and
  `busy` on the session heartbeat, the listening state of a connection, and the narrowed node-tool
  deny list.
- Routes: `GET /harness/events`, `POST .../harness/nodes/claim-batch`,
  `POST .../harness/nodes/heartbeat-batch`, `GET` and `POST .../harness/nodes/{leaseId}/subtasks`
  (listed as pending until the Platform publishes them).

### Changed

- `growcodes workflow wait` listens on the event stream when it is available and returns every
  claimable lease as one batch (one second after the first one appears); `--poll` keeps the
  long-poll. The result has `transport: "stream"` or `"poll"`.
- OAuth token refresh is serialised across processes with a lock file under the config folder, and
  the stored credential is read again under the lock: when many `growcodes` processes share one
  login (the agents of `growcodes listen`), only one refreshes and the others use its new token,
  so a rotated refresh token is never reused.

## [0.3.0] - 2026-12-07

### Added

- `growcodes workflow runs [--active] [--limit <n>]`: the project's recent workflow runs, or only
  the running, pending, paused and waiting ones, with whether an AI step waits for a harness.
- `growcodes workflow stop <executionId> [--reason <text>] --yes`: stops a run and cancels its open
  harness leases. Without `--yes` it exits `2` (`confirmation_required`).
- `growcodes workflow wait [--timeout <seconds>] [--loop] [--max-waits <n>]`: long-polls the
  Platform (1 to 55 seconds, default 50) until an AI step of the project waits for you. `--loop`
  waits again after every empty wait and never polls faster than the server allows.
- `growcodes spec review`: the deterministic specification review (completeness 0 to 100, level
  `empty`/`thin`/`ok`/`rich`, missing topics, questions to ask, Describe phase state).
- Skills pack 1.3.0:
  - New skill `grow-brainstorm-specification`: call `grow_review_specification` before planning;
    when the specification is empty or thin, interview the user one topic at a time (problem and
    audience, core features, user roles, data and integrations, platforms, monetization,
    constraints, success metrics) with options and examples, summarise and confirm, write the
    confirmed answers with `grow_update_specification` and `grow_create_feature`, then review
    again. Never invent facts the user did not confirm.
  - `grow-safety`: new first rule, never use computer use, screen control or browser automation on
    the Grow User Panel or any Grow website; ask the user to do panel-only actions and wait.
    `grow_stop_run` joins the actions that need the user's yes.
  - `grow-work-next-step`: listening mode (`grow_wait_for_work` → claim → work → submit → wait
    again; ask after 10 empty waits in a row; stop when the user says so) and stopping a run
    (`grow_list_runs`, then `grow_stop_run` with `confirm: true` after the user agreed).
  - `grow-project-basics` covers the review and stopping; `grow-prepare-harness` and the Codex
    `AGENTS.md` block carry the no-computer-use rule.
- Harness contract snapshot: the MCP tools `grow_list_runs`, `grow_stop_run`, `grow_wait_for_work`
  and `grow_review_specification` (47 tools), their input and result types,
  `HARNESS_WAIT_TIMEOUT_SECONDS` and `HARNESS_LISTEN_MAX_EMPTY_WAITS`.

### Changed

- `contract/platform-routes.json` gains `pendingRoutes`: routes the CLI calls that the checked
  Platform environment may not serve yet. `scripts/check-openapi.mjs` reports them as a warning
  while they are missing and asks for them to be removed from the list once they are served.

## [0.2.0] - 2026-12-07

### Added

- `growcodes setup [--api-url] [--mcp-url] [--client claude|codex|antigravity|auto] [--mode remote|proxy] [--yes] [--dry-run] [--json]`:
  saves the API and MCP URLs, connects each app (auto = every app whose config folder exists) with
  its MCP entry and the skills pack, then runs `doctor`. It shows the plan and asks before applying;
  without `--yes` and without a terminal it prints the plan and exits `2`.
- `growcodes doctor --json` now reports `cliVersion`, `nodeVersion`, the configured API/MCP URLs and
  where they came from, API and MCP reachability (OAuth metadata at
  `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource`) and the
  installed skills version for each app; doctor warns when an app's skills are older than the
  bundled pack.
- Skills pack 1.2.0: new skill `grow-prepare-harness` (call `grow_prepare_harness` at the start of a
  session, ask the user, install, update and set up the CLI per OS, troubleshooting, and how to go
  on with the MCP tools and the `grow://skills/*` resources when the user says no).
  `grow-work-next-step` and the Codex `AGENTS.md` block start every session with it.
- Harness contract snapshot: the `grow_prepare_harness` MCP tool (43 tools), its input and result
  types and `HARNESS_CLI_MINIMUM_VERSION` (`0.2.0`).

### Changed

- `growcodes doctor`: a missing CLI login is a warning, not a failure (your app's MCP connection
  does not need it). The MCP check reads the server's protected resource metadata.

## [0.1.0] - 2026-12-07

First public release.

### Added

- `growcodes` CLI for Linux, macOS and Windows (Node.js 22 or newer).
- Sign-in with the OAuth device flow (`login`) or a personal harness token
  (`login --token-stdin`); tokens in the OS keychain with a `0600` file fallback; `logout`,
  `whoami`, `use`, `config`.
- Project commands: `projects`, `status`, `spec get|set`, `features`, `plan`, `logo set`.
- Stack commands: `stack status|start|stop`, `services`, `services restart`, `logs`.
- Workspace commands for the project sandbox (`workspace …`) and stack VM services
  (`stack-vm …`): read, write, patch, delete, tree, search, exec, git, without SSH.
- Workflow commands: `workflow list|start|run`, and the harness lease loop
  `workflow nodes|next|claim|instructions|heartbeat|submit|fail|release|call-tool`.
- `growcodes mcp`, a stdio proxy to the Grow MCP server that uses the CLI login.
- `growcodes connect claude|codex|antigravity`: writes the harness MCP config (with backups) and
  installs the skills pack; `--dry-run`, `--mode proxy|remote`.
- `doctor` and `update`.
- Grow Codes skills pack 1.1.0 (`skills/`): seven skills for Claude Code (plugin), Codex and
  Antigravity, generated from one source with a drift check.
- Checksum-verifying installers (`install.sh`, `install.ps1`) with a fallback to GitHub Releases.
- Releases on npm (with provenance), GitHub Releases and `https://downloads.grow.codes/cli/`.

[0.4.0]: https://github.com/grow-codes-packages/growcodes-cli/releases/tag/v0.4.0
[0.3.0]: https://github.com/grow-codes-packages/growcodes-cli/releases/tag/v0.3.0
[0.2.0]: https://github.com/grow-codes-packages/growcodes-cli/releases/tag/v0.2.0
[0.1.0]: https://github.com/grow-codes-packages/growcodes-cli/releases/tag/v0.1.0
