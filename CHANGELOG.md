# Changelog

All notable changes to `@grow-codes/cli` and the Grow Codes skills pack are documented here. The
format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/) (before `1.0.0`, a minor release may change behaviour).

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

[0.3.0]: https://github.com/grow-codes-packages/growcodes-cli/releases/tag/v0.3.0
[0.2.0]: https://github.com/grow-codes-packages/growcodes-cli/releases/tag/v0.2.0
[0.1.0]: https://github.com/grow-codes-packages/growcodes-cli/releases/tag/v0.1.0
