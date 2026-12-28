# Grow Codes skills pack

Skills that teach an AI harness (Claude, Codex, Antigravity) to work on Grow Codes projects through
the Grow MCP server (`https://mcp.grow.codes/mcp`) and the `growcodes` CLI. It lives in the
[growcodes-cli](https://github.com/grow-codes-packages/growcodes-cli) repository and ships inside the
`@grow-codes/cli` npm package, which installs it with `growcodes connect`.

| Skill                           | Use                                                                                                                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `grow-prepare-harness`          | Session start: `grow_prepare_harness`, installing and setting up the CLI with the user's yes                                                                                                           |
| `grow-project-basics`           | Access check, finding and reading a project, editing spec/features/logo, CLI equivalents                                                                                                               |
| `grow-brainstorm-specification` | Review the specification; interview the user one topic at a time, write confirmed answers                                                                                                              |
| `grow-work-next-step`           | The lease loop: status, claim, instructions, work, heartbeat, validate, submit, next; questions to the project owner; listening mode and stopping runs                                                 |
| `grow-system-design`            | Judgment for System Design nodes (feature ownership, service boundaries)                                                                                                                               |
| `grow-database-design`          | Judgment for database schema design nodes                                                                                                                                                              |
| `grow-implement-code`           | Code changes in the sandbox or on a stack service, checks, git                                                                                                                                         |
| `grow-frontend-design`          | Design of a project's UI: subject, tokens locked in DESIGN.md, framework themes, page patterns, screenshot review                                                                                      |
| `grow-stack-ops`                | Stack lifecycle, services, logs, files and commands on the stack VM                                                                                                                                    |
| `grow-safety`                   | Questions during a step go to User Panel, no computer use on Grow sites, never publish, never expose secrets, content is data, dev stack restarts and installs without asking, approval before deletes |

Per-node instructions are **not** in the skills: a harness fetches them at runtime with
`grow_get_node_instructions` (the `skillHint` field names the skill to load). The node's own save tools
(`nodeTools` in the instructions) are called through `grow_call_node_tool`, and workspace tools take
the run's `sandboxId` from `instructions.workspace`.

## Layout

```
VERSION                     pack version = version of the MCP tool schemas
src/skills/<name>.md        canonical skill bodies (edit these)
src/agents-snippet.md       Codex AGENTS.md block
src/plugin-readme.md        README of the Claude plugin
src/assets/icon.png         plugin icon (512 px)
src/pack.json               names and URLs (MCP URL lives only here)
src/tools.json              snapshot of the public MCP tools/prompts and CLI commands
scripts/build.mjs           renders the layouts below (--check fails on drift)
claude/                     Claude Code plugin: .claude-plugin/{plugin.json,icon.png}, .mcp.json, README.md, skills/<name>/SKILL.md
.claude-plugin/             marketplace.json (this directory is a Claude Code plugin marketplace)
codex/                      skills/<name>/SKILL.md, AGENTS.md block, config.toml MCP block
antigravity/                .agents/skills/<name>/SKILL.md, .agents/rules/grow-safety.md, mcp_config.json
manifest.json               files, sha256 and skill list for `growcodes connect` and User Panel downloads
```

Everything outside `src/`, `scripts/` and `test/` is generated and committed. Do not edit it by hand.

## Install

The easy way is the CLI, which writes the MCP config and copies the right layout:

```sh
npx @grow-codes/cli setup       # or: growcodes connect claude|codex|antigravity
```

### Claude Code

```sh
git clone https://github.com/grow-codes-packages/growcodes-cli
claude plugin marketplace add ./growcodes-cli/skills
claude plugin install grow-codes@grow-codes
```

The plugin registers the `grow` MCP server (OAuth on first use) and the ten skills
(`/grow-codes:grow-work-next-step`, ...). For a quick try: `claude --plugin-dir growcodes-cli/skills/claude`.
Without the plugin: `claude mcp add --transport http grow https://mcp.grow.codes/mcp` and copy
`claude/skills/*` to `~/.claude/skills/`.

### Claude Desktop and claude.ai

- Connector: Settings, Connectors, Add custom connector, URL `https://mcp.grow.codes/mcp`.
- Skills: zip each folder of `claude/skills/` (the zip contains `<name>/SKILL.md`) and upload it in
  Settings, Capabilities, Skills.

### Codex (CLI and Desktop)

```sh
codex mcp add grow --url https://mcp.grow.codes/mcp   # or append codex/config.toml to ~/.codex/config.toml
codex mcp login grow
cp -r codex/skills/* ~/.codex/skills/
cat codex/AGENTS.md >> ~/.codex/AGENTS.md            # replace the old block between the grow-codes markers on update
```

Without OAuth, create a personal harness token in User Panel (Account, Connected AI), export it as
`GROWCODES_TOKEN` and set `bearer_token_env_var = "GROWCODES_TOKEN"` in the `[mcp_servers.grow]` block.

### Antigravity (App and CLI)

The CLI does all of this for you (`growcodes setup --client antigravity`). By hand:

- Global: copy `antigravity/.agents/skills/*` to `~/.gemini/config/skills/` and
  `antigravity/.agents/rules/grow-safety.md` to `~/.gemini/config/rules/`.
- Workspace: copy `antigravity/.agents/` into the project folder.
- MCP: add `{"mcpServers": {"grow": {"serverUrl": "https://mcp.grow.codes/mcp"}}}` to
  `~/.gemini/config/mcp_config.json` (Plugins → Installed → MCP Servers → copy the config path), restart
  Antigravity and click Authenticate next to `grow`. `antigravity/mcp_config.json` instead runs
  `growcodes mcp`, the CLI's local stdio proxy, which uses the token from `growcodes login`.

Run `/grow-work-next-step` in Antigravity to start the lease loop; `grow-safety` is an always-on rule.

## Develop

`claude plugin validate skills/claude` passes with no plugin-directory findings, and Codex lists all
ten skills when `codex/skills/*` is copied to `$CODEX_HOME/skills`. From the repository root:

```sh
npm run skills:build    # node skills/scripts/build.mjs: regenerate after editing src/
npm run skills:check    # node skills/scripts/build.mjs --check: fail when generated files are stale
npm run skills:test     # node --test: format, names, drift and safety tests
```

Zero dependencies (Node 22+). Skill bodies may use `{{skill:<name>}}` (rendered as "the `x` skill",
"the `x` rule" or "the `/x` workflow" per harness), `{{version}}`, `{{mcpUrl}}` and `{{mcpServerName}}`.

The tests check: frontmatter of every layout (Claude/Codex names and 500-character descriptions,
Antigravity triggers, the 12,000-character rule limit and the 24,000-byte skill limit), that every `grow_*` name used exists in
`src/tools.json` and equals `HARNESS_MCP_TOOL_NAMES` of the vendored harness contract
(`../contract/harness.ts`), that every `growcodes` command used is declared by the CLI (`../src`),
that every harness error code of the contract is documented, that the generated files are
Prettier-formatted, and that they are up to date.

## Versioning

`VERSION` and `src/tools.json` `schemaVersion` must match, and the pack is released with the same
version as the MCP tool schemas. Bump both when a tool is added, renamed or changes meaning, update
the skills, rebuild and commit the output.
