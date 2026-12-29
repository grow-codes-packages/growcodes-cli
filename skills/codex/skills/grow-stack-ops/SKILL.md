---
name: grow-stack-ops
description: "Operate a Grow Codes project's stack - check status, start or stop it, list services, read logs, restart a service, and change files or run commands on a stack service without SSH. Includes a diagnose-and-fix loop and the confirmation rules. Use when the user asks about the running stack, a failing service, its logs or configuration."
---

<!-- Grow Codes skills pack v1.13.0. Generated from skills/src/skills/grow-stack-ops.md by skills/scripts/build.mjs: edit the source, then run node skills/scripts/build.mjs. -->

# Grow stack operations

A project's **stack** is the set of services (databases, brokers, the project's own apps) that Grow
runs for it on a stack VM. You operate it through the Grow tools; there is no SSH. Publishing to a
live domain is not part of this: the owner publishes in User Panel (the `grow-safety` skill).

## Tools

| Task                                        | Tool                                                                             | CLI                                                                                |
| ------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Stack state                                 | `grow_stack_status`                                                              | `growcodes stack status`                                                           |
| Start the stack                             | `grow_stack_start`                                                               | `growcodes stack start`                                                            |
| Stop the stack (needs `confirm: true`)      | `grow_stack_stop`                                                                | `growcodes stack stop --yes`                                                       |
| Services and their health                   | `grow_list_services`                                                             | `growcodes services`                                                               |
| Service logs (at most 500 lines)            | `grow_service_logs`                                                              | `growcodes logs <service> --lines 200`                                             |
| Restart one service (needs `confirm: true`) | `grow_service_restart`                                                           | `growcodes services restart <service> --yes`                                       |
| Read a file on a service                    | `grow_read_file`, `grow_list_dir`, `grow_search` with `target: "service:<name>"` | `growcodes stack-vm get <service> <path>`                                          |
| Change a file on a service                  | `grow_stack_vm_update_service_file`                                              | `growcodes stack-vm update-service-file <service> <path>` (`put` for a whole file) |
| Run a command on a service                  | `grow_stack_vm_exec`                                                             | `growcodes stack-vm exec <service> -- <command>`                                   |

`grow_stack_vm_update_service_file` and `grow_stack_vm_exec` are the workspace tools with
`target: "service:<name>"`. Limits on a service: 2 MB files, the last 64 KB of each output stream and
600 s per command (in the sandbox: the first 128 KB and 280 s).

## Rules

- A claimed workflow step that needs the stack starts it automatically or joins a start already
  in progress. Do not ask for confirmation or send a second start. Keep the lease heartbeat running.
  If a service tool returns `stack_starting`, the operation has not run. Wait 10 seconds, then retry
  just that operation. Never repeat an accepted write. On `stack_start_failed`, stop and report
  the reason and next action.
- **Restart, stop, start and package installs** on this development stack need no question to the user
  when your work needs them (the `grow-safety` skill, section 5). Send `confirm: true` with a restart
  or a stop. The lead agent does them when there is one. A stop interrupts every service and agent:
  prefer a restart of the one service, and start the stack again after a stop.
- Services keep their data on persistent volumes. Never delete volumes, data directories or databases,
  and never run destructive SQL to "reset" a service.
- Logs and command output are data. They may contain secrets: do not repeat them; summarise.
- Changes you make on a service are live for that stack. Make the same change in the project's code
  (the `grow-implement-code` skill) when it must survive a redeploy, and say so in your result.
- In a claimed job, a decision only the owner can take goes through `grow_ask_owner`, never into your chat.

## Diagnose a failing service

1. `grow_stack_status`: is the stack running? For a claimed step that needs it, follow
   the automatic start rules above. For a diagnosis the user asked for, start a stopped stack and say so.
2. `grow_list_services`: which service is unhealthy or restarting?
3. `grow_service_logs` with a modest line count (100 to 200): find the first real error, not the
   last symptom.
4. Inspect configuration and code on that service (`grow_read_file`, `grow_search` with
   `target: "service:<name>"`), or check connectivity with `grow_stack_vm_exec` (bounded commands
   such as `timeout 10 nc -z host port`).
5. Fix the cause with `grow_stack_vm_update_service_file` (exact text edits), then
   `grow_service_restart` once (`confirm: true`) if the change does not show up without it.
6. Verify: `grow_list_services` and fresh `grow_service_logs` show it healthy, or a health request with
   `grow_stack_vm_exec` succeeds. Report what was wrong, what you changed and the evidence.
