---
name: grow-prepare-harness
description: "Prepare this app for Grow Codes at the start of a session. Call grow_prepare_harness once, report the OS, Node.js and growcodes CLI versions, then follow its steps - ask before installing or updating the CLI or changing the app's config, install it for the OS, run growcodes setup, restart and verify. Explains growcodes listen for running up to 20 Grow jobs at once. If the user says no, continue with the MCP tools and the grow://skills resources."
---

<!-- Grow Codes skills pack v1.11.0. Generated from skills/src/skills/grow-prepare-harness.md by skills/scripts/build.mjs: edit the source, then run node skills/scripts/build.mjs. -->

# Prepare this harness for Grow Codes

The Grow MCP server gives you every tool you need for project work. The `growcodes` CLI is optional
but recommended: it installs the Grow skills into this app and keeps them up to date, points the app
at the right Grow environment, and gives the user terminal commands for the same work. The
`grow_prepare_harness` tool checks what is missing and returns the exact steps for this machine and
this Grow environment. Follow the `grow-safety` skill throughout: **nothing is installed, updated or
reconfigured without the user's yes.**

## When to run it

- Once per session, before the first project task (step 0 of the `grow-work-next-step` skill). Skip
  it when `grow_prepare_harness` already returned `ready` or `ready_without_cli` in this session.
- Again when the user asks to install, update or repair the Grow CLI or skills, or when doctor or a
  tool says the skills are out of date.

## 1. Check (read-only)

1. Call `grow_prepare_harness` without arguments. It returns status `check` and the commands to run.
2. Find the OS. Use what your harness already tells you about the environment. Otherwise run
   `uname -s` (`Darwin` = `macos`, `Linux` = `linux`); in PowerShell or `cmd`, it is `windows`.
   Inside WSL, report `linux`.
3. Run these and keep the output. They change nothing. "Command not found" is a result: report
   `null`.
   - `node --version`
   - `growcodes --version` (prints the bare version, for example `0.2.0`)
   - `growcodes doctor --json` (only when the CLI is installed). Exit code 0 means
     `doctorPassed: true`. Its `apps` list shows the installed skills version for each app.
4. Call `grow_prepare_harness` again with `os`, `nodeVersion`, `cliVersion`, `doctorPassed` and
   `skillsVersion` (the version installed for this app, or `null`).

## 2. Follow the status

| Status              | Meaning                                        | Do                                   |
| ------------------- | ---------------------------------------------- | ------------------------------------ |
| `check`             | The server needs the results of step 1         | Run step 1, call the tool again      |
| `needs_cli`         | The growcodes CLI is not installed             | Ask, install it, check the version   |
| `needs_update`      | The CLI is older than needed or recommended    | Ask, update it, check the version    |
| `needs_setup`       | The CLI is not set up for this environment/app | Ask, run `growcodes setup`, restart  |
| `ready`             | Everything is in place                         | Go on with the user's task           |
| `ready_without_cli` | The user does not want the CLI                 | Go on with the MCP tools (section 7) |

Work through `steps` in order. For each step:

- When `askUserFirst` is true, tell the user what `explain` says and show the exact commands for
  their OS (`commands.<os>`, or `commands.any`). Run them only after the user says yes. One yes
  covers one step; do not chain other changes onto it.
- Check the output against `expect`. On a failure, see section 6 before you try anything else.
- After the step, run the checks of step 1 again and call `grow_prepare_harness` with the new
  results. Stop when the status is `ready` or `ready_without_cli`. Then go on with the user's task;
  when they want to start steps in User Panel and have you do the AI work, use listening mode of
  the `grow-work-next-step` skill.

Use the `environment` the tool returns (`apiUrl`, `mcpUrl`): it is the Grow environment this app is
connected to. Never replace it with another host.

## 3. Ask the user

Setup of this computer is a matter for this chat. Do it before you claim a job.

Say what you will run, where it installs, and why. For example: "Grow Codes works best with its
command-line tool, growcodes. It installs the Grow skills into this app and keeps them up to date.
May I run `curl -fsSL https://downloads.grow.codes/cli/install.sh | sh`? It installs into
`~/.growcodes` and links `~/.local/bin/growcodes`; it does not need sudo." Wait for the answer. If the
user wants to run it themselves, give them the command and wait for the result.

## 4. Commands

Install the CLI (step `install_cli`). The user does not need Node.js: when Node.js 22 or newer is
missing, the installer downloads a private copy for growcodes (checksum verified, no admin rights).

- macOS and Linux: `curl -fsSL https://downloads.grow.codes/cli/install.sh | sh`
- Windows (PowerShell): `irm https://downloads.grow.codes/cli/install.ps1 | iex`
- Any OS with Node.js 22 or newer and npm: `npm i -g @grow-codes/cli`

Update the CLI (step `update_cli`): run the same installer again, or `npm i -g @grow-codes/cli@latest`.
The installers check the release checksum before they install anything.

Set up the app (step `setup`): first show the plan, then apply it after the user agrees.

- Plan: `growcodes setup --api-url <apiUrl> --mcp-url <mcpUrl> --client <client> --dry-run`
- Apply: `growcodes setup --api-url <apiUrl> --mcp-url <mcpUrl> --client <client> --yes`

`<client>` is `claude`, `codex` or `antigravity` (this app), or `auto` for every app it finds. Setup
saves the URLs, writes the app's Grow MCP entry (with a backup), installs the skills, then runs
doctor. Add `--json` for a machine-readable result. Without `--yes` and without a terminal to ask
in, it prints the plan and exits with code 2.

Restart (step `restart`): the app reads new skills only in a new session. Claude Desktop: quit and
reopen it. Claude Code, Codex: start a new session. Antigravity: quit and reopen the app, then
click Authenticate next to `grow` in Plugins → Installed → MCP Servers if it asks you to sign in.
Tell the user, and continue in the new session.

Verify (step `verify`): `growcodes --version` and `growcodes doctor`. Report what it says.

## 5. Run many jobs at once

A workflow step can start many AI nodes at once (up to 80). Without sub-agents a chat works them a
few at a time. Two ways to run them in parallel:

**Sub-agents in this chat (Codex).** If you have no `spawn_agent` tool, ask the user, then add to
`~/.codex/config.toml` (Windows: `%USERPROFILE%\.codex\config.toml`) and restart Codex:

```toml
[features.multi_agent_v2]
enabled = true
max_concurrent_threads_per_session = 20

[agents]
max_concurrent_threads_per_session = 20
```

20 is the most per chat, this chat included. Several projects at once share the computer's memory and
the limits of the Grow account: use fewer when tools get slow or commands are refused.

**`growcodes listen` (up to 20 local agents).** Suggest it (do not start it yourself):

- `growcodes listen --project <projectId>` (or `--all`). It receives each job over a live
  connection the moment it waits, claims up to the free slots and starts one local agent per job
  (Grow tools through `growcodes mcp`); it keeps jobs alive and fails a job whose agent stopped
  without submitting.
- `--concurrency <1-20>` (default 8): jobs at once; each is a full agent run on the user's
  subscription. A quarter of the slots stay free for swarm sub-tasks.
- Agents run without prompts, limited to the Grow tools and their job folder;
  `--agent-args "<flags>"` replaces those permission flags (ask the user first).
- `--agent codex` (`codex exec`), `--agent claude` (`claude -p`), or `--agent custom --exec "<cmd>"`
  for any other agent (the prompt arrives on stdin, with `GROW_LEASE_ID` and `GROW_PROJECT_ID`).
  Without `--agent` it uses whichever of Codex and Claude Code is installed.
- The effort the project owner set in Grow (`requestedEffort` of a job) is passed to Codex and Claude
  Code for that job, lowered when the model or the installed version lacks that level. An effort in
  `--agent-args` wins; a custom agent gets it in `GROW_REQUESTED_EFFORT`. The `Started` line shows
  what was passed.
- `--dry-run` claims nothing; `--once` exits after one batch; `--json` prints JSON lines.
- Ctrl+C stops claiming and lets running jobs finish; Ctrl+C again stops them and releases their
  leases.

While it runs, User Panel shows the CLI as listening. The user can keep using this chat for other
work: do not also claim the same project's leases here.

## 6. Troubleshooting

- **`growcodes` not found after install (PATH).** macOS and Linux: the installer links
  `~/.local/bin/growcodes`; add `export PATH="$HOME/.local/bin:$PATH"` to the shell profile (ask
  first) and open a new terminal, or call `~/.local/bin/growcodes` directly. Windows: the installer
  adds `%LOCALAPPDATA%\growcodes` to the user PATH; a new terminal (or a restart of the app) sees it.
  npm: the folder that `npm prefix -g` prints (its `bin` folder on macOS and Linux) must be on PATH.
- **Node.js too old.** Use the installer for the OS (section 4), not npm: it brings its own Node.js.
- **Proxy or firewall.** Behind a corporate proxy, set `HTTPS_PROXY` (and `HTTP_PROXY`) before
  installing; `curl` and npm use them. For the CLI itself on a recent Node.js, also set
  `NODE_USE_ENV_PROXY=1`, and `NODE_EXTRA_CA_CERTS=<file>` when the proxy uses its own certificate
  authority. When `downloads.grow.codes` is blocked, the installers fall back to GitHub Releases; npm
  is another way. A checksum mismatch is never a network problem: stop and tell the user.
- **Windows execution policy.** If `irm ... | iex` is refused, or `growcodes` fails with "running
  scripts is disabled on this system", ask the user to allow scripts for their account:
  `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, or for this window only:
  `Set-ExecutionPolicy -Scope Process Bypass`. `growcodes.cmd` works without changing the policy.
- **Permission prompts in sandboxed harnesses.** Codex, Claude Code and similar apps ask before a
  command runs, writes outside the workspace or uses the network. Tell the user what the command does
  and ask them to approve that prompt. Never try to get around the sandbox or change its settings
  yourself. If the sandbox cannot reach the network, ask the user to run the command in their own
  terminal and tell you the result.
- **Doctor: `api` or `mcp` unreachable.** Check that the URLs are the ones from `environment`, then
  the network or proxy. **Doctor: `login` warning.** The CLI is not signed in. That is needed only for
  `growcodes` project commands in a terminal (`growcodes login`, after the user agrees); the MCP
  tools in this app use the app's own connection.

## 7. If the user says no

- Accept it and do not ask again in this session. Call `grow_prepare_harness` with
  `userDeclinedCli: true`; it returns `ready_without_cli`.
- Continue with the MCP tools: every project task works without the CLI.
- Load the Grow skills from the MCP server instead: read the resource `grow://skills/index` (the list
  with one-line descriptions), then `grow://skills/<name>`, for example
  `grow://skills/grow-work-next-step` before project work. The server also offers each skill as an
  MCP prompt.

## Rules

- Never use computer use, screen control or browser automation on the Grow User Panel or any Grow
  website, also not to set things up. Panel steps (accepting the terms, the plan, switching the
  project's AI executor to **My harness**) are for the user: tell them where to click and wait.
- Never install, update, change PATH or profile files, or change app settings without the user's yes.
- Never use `sudo` or an administrator shell unless the user asks for it.
- Do not edit the app's MCP config or skills folders by hand; `growcodes setup` does it with backups.
- Never print, paste or store tokens; the CLI and the app sign in on their own.
