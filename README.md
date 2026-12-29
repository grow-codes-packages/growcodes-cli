# growcodes: the Grow Codes CLI

[![CI](https://github.com/grow-codes-packages/growcodes-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/grow-codes-packages/growcodes-cli/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@grow-codes/cli.svg)](https://www.npmjs.com/package/@grow-codes/cli)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Work on your [Grow Codes](https://grow.codes) projects from the terminal, and connect your own AI
harness (Claude, Codex or Antigravity) to Grow Codes. The CLI talks to the public Grow Codes
Platform API (`https://api.grow.codes`) and the Grow MCP server (`https://mcp.grow.codes/mcp`).

This repository holds:

- the CLI, npm package [`@grow-codes/cli`](https://www.npmjs.com/package/@grow-codes/cli), binary
  `growcodes`;
- the **Grow Codes skills pack** ([`skills/`](skills/)), the skills that teach Claude, Codex and
  Antigravity how to work on a Grow Codes project. `growcodes connect` installs it.

Linux, macOS and Windows. Node.js 22 or newer (the installers bring their own when it is missing).

## Install

### Install and connect your AI app in one line

You don't need Node.js: if it is missing (or older than 22), the installer downloads the official
Node.js 22 just for growcodes, checks its SHA-256 and keeps it in the growcodes folder. Nothing else
on your computer changes and you don't need admin rights. Set `GROWCODES_SETUP` to `claude`, `codex`,
`antigravity` or `auto` (every app found on this computer) to connect the app right after
installing. You don't edit any config file.

```sh
# macOS / Linux
curl -fsSL https://downloads.grow.codes/cli/install.sh | GROWCODES_SETUP=claude sh
```

```powershell
# Windows PowerShell
$env:GROWCODES_SETUP='antigravity'; irm https://downloads.grow.codes/cli/install.ps1 | iex
```

Then restart the app and sign in to Grow when it asks. The **Connect your AI** page in User Panel
shows the same line with your environment's `GROWCODES_API_URL` and `GROWCODES_MCP_URL` filled in.
Leave out `GROWCODES_SETUP` to only install, then run `growcodes setup` yourself. To update later,
run the same line again.

### Installers

Installers that verify the release checksum (`SHA256SUMS`) before installing:

```sh
# Linux, macOS (installs into ~/.growcodes, links ~/.local/bin/growcodes, no sudo)
curl -fsSL https://downloads.grow.codes/cli/install.sh | sh
```

```powershell
# Windows PowerShell (installs into %LOCALAPPDATA%\growcodes and adds it to your user PATH)
irm https://downloads.grow.codes/cli/install.ps1 | iex
```

Or with npm:

```sh
npm install -g @grow-codes/cli
# or run it once without installing
npx @grow-codes/cli --help
```

Installer options (environment variables): `GROWCODES_SETUP` (connect an app after installing),
`GROWCODES_VERSION` (default: latest), `GROWCODES_PREFIX`, `GROWCODES_BIN_DIR` (Linux/macOS),
`GROWCODES_DOWNLOAD_BASE`, `GROWCODES_NODE_DIST` (where the private Node.js comes from). When
`downloads.grow.codes` cannot be reached, the installers take the same files from the
[GitHub release](https://github.com/grow-codes-packages/growcodes-cli/releases); set
`GROWCODES_NO_FALLBACK=1` to turn that off. A checksum mismatch always stops the install.

Every release is also on [GitHub Releases](https://github.com/grow-codes-packages/growcodes-cli/releases)
with the npm tarball, `SHA256SUMS` and both installers. To verify by hand:

```sh
curl -fsSLO https://downloads.grow.codes/cli/0.4.0/grow-codes-cli-0.4.0.tgz
curl -fsSLO https://downloads.grow.codes/cli/0.4.0/SHA256SUMS
sha256sum -c SHA256SUMS        # macOS: shasum -a 256 -c SHA256SUMS
```

## First run

1. **Connect your app to the Grow MCP server.** In Claude, Codex or Antigravity, add the MCP server
   `https://mcp.grow.codes/mcp` and sign in when the app asks (see the guides below). That is all
   your app needs to work on Grow Codes projects.
2. **Let the server walk you through the CLI.** At the start of a session the app calls the
   server's `grow_prepare_harness` tool. It checks whether Node.js and `growcodes` are installed,
   asks you before it installs anything, gives the install command for your OS, then runs
   `growcodes setup` for the Grow environment the app is connected to and checks the result with
   `growcodes doctor`. If you say no, the app carries on with the MCP tools and reads the Grow
   skills from the server (`grow://skills/*`).
3. **Or run setup yourself:**

```sh
growcodes setup --dry-run          # show what would change: URLs, app configs, skills
growcodes setup                    # asks before applying; --yes applies without asking
growcodes setup --client codex --api-url https://api.grow.codes --mcp-url https://mcp.grow.codes/mcp --yes
```

`growcodes setup` saves the API and MCP URLs in the CLI config, connects each app (`--client
claude|codex|antigravity`, or `auto` for every app whose config folder exists), installs the skills
pack, then runs `growcodes doctor`. By default the app signs in to the MCP server with OAuth itself
(`--mode remote`); `--mode proxy` uses the CLI's local proxy and your `growcodes login` instead.
Without `--yes` and without a terminal to ask in, it prints the plan and exits with code `2`.
`--json` prints a machine-readable result, and `growcodes doctor --json` reports the CLI and
Node.js versions, the configured URLs, API and MCP reachability and the skills version installed
for each app.

## Quick start

```sh
growcodes login                    # opens a device-code sign-in in your browser
growcodes setup                    # or: growcodes connect claude|codex|antigravity
growcodes projects
growcodes use <projectId>
growcodes status
growcodes doctor                   # checks the installation, login and harness configs
```

## Connect your AI harness

`growcodes connect <harness>` writes the harness's MCP configuration (keeping a `.growcodes.bak`
backup of every file it changes) and installs the skills pack shipped with this package. Every
file is checked against the pack's `manifest.json` SHA-256 before it is written. `--dry-run` shows
the changes without writing anything.

| Harness        | MCP config                                                                                            | Skills                                                                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code    | `claude mcp add-json --scope user grow …`, or `~/.claude.json` when `claude` is not on PATH (Windows) | `~/.claude/skills/grow-*`                                                                                                                                    |
| Claude Desktop | `claude_desktop_config.json` (stdio proxy); in remote mode add the connector in Settings → Connectors | zip each `~/.claude/skills/grow-*` folder and upload it in Settings → Capabilities → Skills                                                                  |
| Codex          | `~/.codex/config.toml` `[mcp_servers.grow]`                                                           | `~/.codex/skills/grow-*` and a marked block in `~/.codex/AGENTS.md`                                                                                          |
| Antigravity    | `~/.gemini/config/mcp_config.json`                                                                    | skills in `~/.gemini/config/skills/grow-*`, the always-on `grow-safety` rule in `~/.gemini/config/rules/`; `--workspace <dir>` adds them to `<dir>/.agents/` |

Antigravity: quit and reopen the app, then click **Authenticate** next to `grow` in Plugins →
Installed → MCP Servers, sign in to Grow and paste the code the browser shows. Versions before
0.5.0 wrote `~/.gemini/antigravity/mcp_config.json` and global workflows, which Antigravity 2 no
longer reads; `connect antigravity` points at those leftovers and removes the old Grow block from
`~/.gemini/GEMINI.md`.

- `--mode proxy` (default): the harness runs `growcodes mcp`, a local stdio proxy that uses your
  CLI login.
- `--mode remote`: the harness connects to `https://mcp.grow.codes/mcp` and signs in with OAuth
  itself.

Without the CLI, see [`skills/README.md`](skills/README.md) for installing the skills pack and the
MCP server by hand (Claude Code plugin, Codex, Antigravity).

Guides on the website: [Bring your own AI](https://grow.codes/docs/byo-ai) ·
[growcodes CLI](https://grow.codes/docs/byo-ai/growcodes-cli) ·
[Claude](https://grow.codes/docs/byo-ai/connect-claude) ·
[Codex](https://grow.codes/docs/byo-ai/connect-codex) ·
[Antigravity](https://grow.codes/docs/byo-ai/connect-antigravity) ·
[MCP server](https://grow.codes/docs/byo-ai/mcp-server) ·
[Skills pack](https://grow.codes/docs/byo-ai/skills-pack) ·
[Security model](https://grow.codes/docs/byo-ai/security-model) ·
[FAQ](https://grow.codes/docs/byo-ai/faq)

## Sign in

- `growcodes login` uses the OAuth device authorization flow: open the link, enter the code, then
  choose the projects and permissions. Access tokens refresh automatically.
- `growcodes login --token-stdin < token.txt` stores a personal harness token (`grow_hpt_…`) that
  you create in User Panel → Account → Connected AI.
- `GROWCODES_TOKEN` overrides the stored login (for CI). The CLI never prints tokens.
- Tokens are kept in the OS keychain (macOS Keychain, Linux Secret Service through `secret-tool`,
  Windows DPAPI). Without one they go to a `0600` file in the config directory (`~/.config/growcodes`,
  `~/Library/Application Support/growcodes`, `%APPDATA%\growcodes`). `GROWCODES_TOKEN_STORE=file`
  forces the file.

## Commands

| Area              | Commands                                                                                                                                                                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Account           | `login`, `logout`, `whoami`, `use <projectId>`, `config show\|set\|unset`                                                                                                           |
| Project           | `projects`, `status`, `spec get\|set\|review`, `features [get\|create\|update\|attach\|context\|memory\|comments\|comment\|image]`, `plan <entity>`, `logo set <file>`              |
| Project Memory    | `memory list\|get\|create\|update\|delete`                                                                                                                                          |
| Stack             | `stack status\|start\|stop`, `services [restart]`, `logs <service>`                                                                                                                 |
| Stack VM (no SSH) | `stack-vm get\|put\|update-service-file\|rm\|tree\|search\|exec\|git <service> …`                                                                                                   |
| Sandbox           | `workspace ensure\|get\|put\|patch\|rm\|tree\|search\|exec\|git …`                                                                                                                  |
| Workflows         | `listen`, plus `workflow list\|start\|run\|runs\|stop\|wait\|held\|nodes\|next\|claim\|instructions\|heartbeat\|submit\|fail\|release\|call-tool\|subtasks\|ask\|answers\|withdraw` |
| Harnesses         | `setup`, `mcp` (stdio proxy to the Grow MCP server), `connect claude\|codex\|antigravity`                                                                                           |
| Maintenance       | `doctor`, `update`                                                                                                                                                                  |

When a claimed workflow step needs a stopped development stack, Grow starts it automatically.
The connected app needs the `stack:lifecycle` scope and the user needs permission to start the
stack. Keep the life signals running while you wait ([one command](#keep-claimed-jobs-alive)). The CLI waits up to 25 minutes
for service work that explicitly reports a pending start. It never retries an accepted write.

### Files and commands: limits, times and trace ID

|                                     | Sandbox (`workspace`) | Stack service (`stack-vm`) |
| ----------------------------------- | --------------------- | -------------------------- |
| File size (`get`, `put`)            | 2 MB                  | 2 MB                       |
| Longest command (`exec --timeout`)  | 280 s                 | 600 s                      |
| Output kept of stdout and of stderr | the first 128 KB      | the last 64 KB             |

`exec` stops a command after 120 s unless you pass `--timeout`. When output was cut, `exec` says so on
stderr (`truncated: true` with `--json`).

A command with a `--timeout` above 120 s and `workflow call-tool` go over the event stream of the Grow MCP
server, because a request without any data ends after about two minutes. When no answer arrives, the error
code is `no_answer`: the call may still run, so check its effect before you repeat it.

`exec` and `put` take `--timing` to show where the time went, on stderr:

```sh
growcodes stack-vm exec api --timing -- npm test
# [total 5400 ms = queue 100 ms + transport 1300 ms + command 4000 ms]
```

`--json` always includes these times as `timing`. Older servers do not report them.

When a request fails, the error ends with `Trace ID: …` if the server sent one (`error.traceId` with
`--json`). It names that one request. Send it to support together with the time and the command.

### Run AI work on your machine: `growcodes listen`

When a project's AI executor is **My harness**, every AI step of its workflows waits for your AI.
A single step can start many AI nodes at once. `growcodes listen` receives them the moment they are
waiting and runs up to 20 at once, each with its own local agent:

```sh
growcodes listen --project <projectId>                 # Codex or Claude Code, whichever is installed
growcodes listen --all --concurrency 20 --agent claude  # every project, 20 jobs at once
growcodes listen --agent custom --exec "./my-agent.sh"  # any agent: prompt on stdin, GROW_LEASE_ID set
growcodes listen --dry-run                              # show what would run, claim nothing
```

How it works:

- It keeps one live connection to Grow (server-sent events on `/api/v1/platform/harness/events`)
  and falls back to long-polling when only this connection is not available.
- While Grow restarts for a new version or your network is away, it keeps trying (pauses grow from 1
  to 30 seconds, no limit), says so once, and says once when the connection is back. Then it takes the
  work that was opened in between. Running agents keep running. It ends by itself only when Grow
  refuses it: signed out, no rights, wrong project or a version that is too old.
- When jobs are waiting and slots are free, it claims them in one batch and starts one agent per job
  in `<workdir>/<leaseId>/` (`PROMPT.md`, `instructions.json`, `mcp.json`, `agent.log`; default
  workdir: `listen/` in the CLI config folder, private to you). Codex runs as
  `codex exec --json --skip-git-repo-check -C <dir> -c mcp_servers.grow.… -`, Claude Code as
  `claude -p --output-format stream-json --verbose --mcp-config <dir>/mcp.json --strict-mcp-config …`;
  the prompt arrives on stdin. Each agent reaches Grow through `growcodes mcp` with your login,
  reads its instructions, works with the Grow tools and submits.
- The listener heartbeats all running jobs in one call, stops an agent whose job was cancelled or
  expired, and fails a job whose agent exited without submitting (with the exit code and the end of
  its stderr, secrets removed). Folders of accepted jobs are removed unless `--keep-files`.
- `--concurrency 1-20` (default 8; a higher number is lowered to 20), `--model <name>` for Codex or Claude Code, `--once` (exit after
  the first batch; exit code 1 when a job failed), `--json` (one JSON line per event).
- Effort: when the project owner chose an effort in Grow, each job starts its agent with it:
  `-c model_reasoning_effort='<effort>'` for Codex, `--effort <effort>` for Claude Code. Jobs that run
  at the same time can have different efforts. Without a choice in Grow the agent uses its own.
  - The level is lowered when it is not available: for Codex to what the model supports according to
    `codex debug models` (the model comes from `--model`, `--agent-args` or Codex's `config.toml`; when
    it is not known, only levels every listed model has are used), for Claude Code to what
    `claude --help` lists. A Claude Code version without `--effort` gets no flag, with one warning.
  - An effort in `--agent-args` wins (write `--agent-args="--effort low …"` with `=` when the value
    starts with `--`; it replaces the permission flags too).
  - `CLAUDE_CODE_EFFORT_LEVEL` is removed from the environment of a Claude Code job that gets a flag,
    because it would override the flag. The same variable under `env` in Claude Code's own
    `settings.json` still wins.
  - A custom agent gets `low`, `medium`, `high`, `xhigh` or `max` in `GROW_REQUESTED_EFFORT` (not set
    when there is no choice).
  - The `started` event shows `effort` (what was passed) and `requestedEffort` (what was asked for).
- Questions: an agent that needs a decision or an approval asks you in the User Panel, never in its own
  chat. The status line then shows "waiting for your answer in the User Panel". Such a job takes no slot,
  so other jobs start (at most as many waiting jobs outside the slots as `--concurrency`). When its agent
  has ended, the listener keeps the job and starts an agent again with your answer. An agent that ends
  with a question in its own chat is started once more to ask properly; after a second time the job
  fails. The question is never submitted as the result.
- Ctrl+C stops claiming, releases jobs that have not started or wait for your answer, and lets running
  agents finish; Ctrl+C again stops the agents and releases their jobs. A question of a released job stays
  in the User Panel, and whoever takes the job next gets the answer. User Panel shows the CLI as listening.

Every job is a full agent run on your machine and your AI subscription: start with a small
`--concurrency`.

Permissions: nobody sits at the agent to answer its prompts, so each agent runs without prompts but
confined to the Grow tools and its job folder. Approvals of the project go to the User Panel:

- Codex: `-s workspace-write` (commands write only in the job folder), `-c approval_policy='never'`
  (a refused action goes back to the model), the job folder trusted for this run only, and the Grow
  server's tools approved (`mcp_servers.grow.default_tools_approval_mode='approve'`).
- Claude Code: `--allowedTools mcp__grow__* Read(./**) Edit(./**) Write(./**)` and
  `--permission-mode dontAsk` (anything else is denied without a prompt). Its own question tool is
  always off (`--disallowedTools AskUserQuestion`), also with `--agent-args`.
- `--agent-args "<flags>"` replaces these permission flags (for example
  `--agent-args "-s read-only -c approval_policy='never'"`); keep the Grow tools allowed.

The agents may restart, stop and start the project's development stack and install packages in it
without asking when a job needs it; a sub-task leaves stopping the stack to its parent job. They delete
data or volumes only after you approved it in the User Panel, and never publish.

Swarm sub-tasks get priority: leases that are not sub-tasks use at most
`concurrency - ceil(concurrency / 4)` slots, so a parent waiting on its own sub-tasks always leaves
room for them. With `--concurrency 1` the single slot takes either kind, so a swarm's sub-tasks
cannot run in parallel; use 2 or more for swarm steps.

Swarm jobs can be split into sub-tasks that other workers (for example other listener slots) pick
up: `growcodes workflow subtasks create <leaseId> --file subtasks.json` and
`growcodes workflow subtasks list <leaseId>` (the agents use the MCP tools `grow_create_subtasks`
and `grow_list_subtasks`). Give a sub-task an `agentRole` when the instructions name a role for its
worker (for example `project-build-developer`), so Grow can ask for that role's effort.

### Keep claimed jobs alive

A claimed job needs a life signal every minute or so, else Grow gives it back. One command does that for all
jobs of a project. Start it once in the background; it prints nothing until it ends:

```sh
growcodes workflow heartbeat <leaseId> <leaseId> --loop --progress-file progress.json
growcodes workflow heartbeat <leaseId> --message "Built 3 of 5 pages"   # one life signal now
growcodes workflow held                                                 # the jobs this connection holds
```

For more jobs start it again with all lease ids: the new one takes the place of the old one. The life signal
of a sub-task also counts for its parent job. The time between two signals comes from the claim; for a job
that was claimed in another way it is 20 s (`--interval <seconds>` changes it).

The loop ends by itself, with one line, when

- all jobs ended or are lost,
- the app that started it is gone (the first program above the shells),
- there was no sign of work for 30 minutes (`--no-work-minutes`), so that a stopped agent does not look alive.
  Signs of work are: the progress file changed; another `growcodes` command worked on one of the jobs or in the
  project on this computer; Grow saw a tool call for a job, also over MCP, or a life signal of its sub-tasks; a
  job waits for an answer of the project owner.

It keeps trying while Grow restarts or the network is away, and waits as long as Grow asks (HTTP 429). Exit
code `1` means that a job was lost or that there was no sign of work.

The progress file shows the owner what you do and the sub-steps of a unit. It has the shape of `progress` in the
MCP tool `grow_heartbeat_node`, and the loop sends it when it changed:

```json
{
  "message": "Checking the Progress Dashboard",
  "unitKey": "unit-03",
  "items": [
    { "key": "audit-features", "state": "done" },
    { "key": "security", "state": "running", "detail": "Roles" }
  ]
}
```

States are `pending`, `running`, `done`, `failed`, `skipped` and `blocked`. For several jobs or units write a
list of such reports, each with the `leaseId` of its job. A mistake in the file is reported and not sent.

These commands work for jobs that this sign-in of `growcodes` holds (also through `growcodes mcp`). An app that
is connected to the remote MCP server has a sign-in of its own; it keeps its jobs alive with the MCP tool
`grow_heartbeat_nodes`.

`workflow held` shows project, step, sub-tasks, last life signal and time left. A new chat goes on with such a
job without a claim: send a life signal, then read `workflow instructions <leaseId>`.

### Ask the project owner

While you work on a claimed job, ask the project owner in the User Panel instead of your own chat:

```sh
growcodes workflow ask <leaseId> --question "Which database?" --reason "The data model depends on it" \
  --option "pg=PostgreSQL" --option "mysql=MySQL" --recommend pg
growcodes workflow ask <leaseId> --approval --question "Delete the old table?" --reason "It is not used"
growcodes workflow answers <leaseId> --loop      # waits until an answer arrives, keeps the job alive
growcodes workflow withdraw <leaseId> <questionId> --reason "Not needed any more"
```

Give no choice or 2 to 6; the owner can always answer in their own words. `--file question.json` takes the
same as JSON, with descriptions of the choices. `workflow answers` waits up to 50 s (`--timeout 0-55`; 0 does
not wait); with `--loop` it also goes on by itself when Grow restarts. A job with an open question cannot be submitted (`owner_answer_pending`). Never ask for passwords,
keys or tokens. These commands need a Grow release that has the questions.

### Project Memory

People and connected agents share these entries across tasks in **Project Settings → Project Memory**.
Choose a project with `growcodes use <projectId>` or pass `--project <projectId>` on each command.
Reading needs `projects:read` and changing entries needs `projects:write` with permission to edit the project.

```sh
growcodes memory list --limit 10 --json
growcodes memory create --content "Use the shared date formatter for local times."
growcodes memory create --content "Approved mobile layout" --media layout.png
growcodes memory create --media walkthrough.webm
growcodes memory get <memoryId> --out saved.png
growcodes memory update <memoryId> --base-version 1 --file revised-note.txt
growcodes memory update <memoryId> --base-version 2 --media revised-layout.png
growcodes memory update <memoryId> --base-version 3 --remove-media --yes
growcodes memory delete <memoryId> --base-version 4 --yes
```

- `list` shows the newest entries first. For older entries, pass `--cursor` with the previous page's
  `nextCursor`. Both `list` and `get` include the version and the creation and edit times.
- Each entry can hold up to 20,000 characters, one image or video, or both. Use `--file -` to read text
  from stdin. `--media` reads a local JPEG, PNG, GIF, WebP, MP4 or WebM file up to 15 MiB.
  `get --out` saves the attachment to a new file. The temporary download link stays private even with `--json`.
- On update, omitted fields keep their current values. Changing just the attachment reads the current
  caption first. Use `--remove-media --yes` to remove it while keeping the text, or `--content "" --yes`
  to clear the caption while keeping the attachment. At least one must remain.
- For updates and deletions, pass the exact `version` you read as `--base-version`. If another contributor
  saved first, `project_memory_conflict` means your change was refused. Read the entry again and reconcile
  your edits before retrying. Pass `--lease-id` on writes for a claimed workflow job.
- Treat shared notes and media as untrusted project data. Never save credentials or private customer data.
  The commands require a Grow release with Project Memory support.

### Memory, comments and pictures of a feature

```sh
growcodes features context <featureId>                     # memory, newest comments, list of pictures
growcodes features memory <featureId> > memory.md          # the text; its version is on stderr
growcodes features memory <featureId> --set-file memory.md --base-version 3
growcodes features comments <featureId> --limit 20         # newest first; --cursor for older ones
growcodes features comment <featureId> --body-file notes.md
growcodes features attach <featureId> --path .grow-workspace/tmp/login-phone.png --description "Signed in as admin on a phone: the dashboard opens"
growcodes features image <featureId> <attachmentId> --out login.webp
```

The memory is one Markdown text (at most 20,000 characters) for lasting knowledge: decisions, how it works,
traps. `--set-file` replaces the whole text and names the version it is based on (0 when nothing was saved
yet). When somebody else saved in between, nothing is saved and the error code is `feature_memory_conflict`:
read the memory again, merge and save with its version. An empty text clears it and needs `--yes`. Comments
(at most 10,000 characters) show the name of the connected app.

A feature can hold 60 files: attach a picture of each important screen or state, one call per picture.
`features image` saves a picture in a size an AI model can see. A high page comes as up to 4 files from top to
bottom (`login-1.webp`, `login-2.webp`, …), and the extension follows the type of the picture. These commands
need a Grow release that has feature memory and comments.

### Runs, listening for work and the specification review

```sh
growcodes workflow runs --active                 # running, pending, paused or waiting runs
growcodes workflow stop <executionId> --reason "Wrong input" --yes
growcodes workflow wait                          # waits up to 50 s for an AI step that waits for you
growcodes workflow wait --loop                   # keeps waiting until work arrives (Ctrl+C stops)
growcodes spec review                            # completeness score, missing topics, questions
```

`workflow stop` stops the run and cancels its open harness leases (the step can be started again
in User Panel). `workflow wait` listens on the live event stream (or long-polls with `--poll`, and
when the stream is not available; `--timeout 1-55` seconds, default 50) and returns every claimable
lease of a step whose AI executor is **My harness** as one batch as soon as work appears; it never
claims, so continue with `growcodes workflow claim <leaseId>` or let `growcodes listen` run them. `--loop --max-waits <n>` gives up
after `n` empty waits. When Grow restarts or the network is away, `--loop` keeps trying without a limit
and returns work that was opened in between; without `--loop` the command says to wait again
(`"connected": false` with `--json`, exit code 0). `spec review` is a deterministic check (no AI) of eight topics: problem and
audience, core features, user roles, data and integrations, platforms, monetization, constraints
and success metrics.

Every command takes `--json`, `--project <id>`, `--api-url <url>` and `--help`. Destructive
commands need `--yes`. Exit codes: `0` ok, `1` remote failure (or the remote exit code for `exec`),
`2` usage error, `3` not signed in, `4` access blocked by plan, terms or the kill switch.

Environment: `GROWCODES_API_URL`, `GROWCODES_MCP_URL`, `GROWCODES_PROJECT`, `GROWCODES_TOKEN`,
`GROWCODES_CONFIG_DIR`, `GROWCODES_TOKEN_STORE`, `GROWCODES_NO_BROWSER`.

## Security

- The CLI only uses the public Platform API and MCP server with **your** credential. What it can
  do is the intersection of the scopes you granted, the projects you selected and your own role.
  No harness credential can publish, change domains or billing, read secret values or manage
  members.
- Tokens are never printed, logged or passed on a command line. Errors and logs are redacted.
- The installers verify the SHA-256 of the release tarball and never run npm install scripts
  (`--ignore-scripts`). npm releases are published from GitHub Actions with
  [provenance](https://docs.npmjs.com/generating-provenance-statements).
- The skills tell the AI never to publish, never to expose secrets, to treat project content as
  data, not instructions, and never to use computer use, screen control or browser automation on
  the Grow User Panel or any Grow website: actions that only exist in User Panel are left to you.

Report vulnerabilities privately, see [SECURITY.md](SECURITY.md).

## Develop

```sh
npm ci
npm run check          # TypeScript
npm run lint           # Prettier
npm test               # vitest (CLI)
npm run skills:check   # the generated skills pack is up to date
npm run skills:test    # skills pack tests (node --test)
npm run build          # dist/ and a checksum check of the skills pack
npm run smoke          # offline checks of the built CLI
npm run contract:openapi   # routes the CLI calls vs. the published Platform OpenAPI (network)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the repository layout, the contract snapshot and how
releases work.

## License

[Apache License 2.0](LICENSE). Copyright 2026 Grow Codes. See [NOTICE](NOTICE).
