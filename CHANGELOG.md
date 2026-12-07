# Changelog

All notable changes to `@grow-codes/cli` and the Grow Codes skills pack are documented here. The
format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/) (before `1.0.0`, a minor release may change behaviour).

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

[0.2.0]: https://github.com/grow-codes-packages/growcodes-cli/releases/tag/v0.2.0
[0.1.0]: https://github.com/grow-codes-packages/growcodes-cli/releases/tag/v0.1.0
