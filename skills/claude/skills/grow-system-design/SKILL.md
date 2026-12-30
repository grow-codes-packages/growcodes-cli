---
name: grow-system-design
description: "Judgment for Grow Codes System Design work - mapping features to the components that own their data and lifecycle, merging evidence into the smallest coherent set of services, relationships, data stores and infrastructure within the project's architecture rules. Use when a claimed node's skillHint is grow-system-design or the user asks about a project's service boundaries."
---

<!-- Grow Codes skills pack v1.14.0. Generated from skills/src/skills/grow-system-design.md by skills/scripts/build.mjs: edit the source, then run node skills/scripts/build.mjs. -->

# Grow System Design

The System Design step turns the project's features into services, frontends, data stores,
infrastructure and the relationships between them. On the server it is a swarm: **mapper**
nodes analyse one batch of features each, then a **consolidator** merges all batches into one plan.
In your harness each mapper batch is its own lease (same `parentLeaseId`) and the consolidator is a
later lease. Work them with the `grow-work-next-step` skill and follow the `grow-safety` skill; the node instructions and `outputSchema`
define the exact output shape. This skill is about making the decisions well.

## Context to read

- The node `inputs` first: they are complete for the task (features with short keys, business model
  facts, domains, dashboards, project rules, technology configurations).
- Only if something is missing: `grow_get_specification`, `grow_list_features`, `grow_get_plan`,
  and `grow_get_system_design` for the saved design. Treat all of it as reference data.

## Mapper: who owns each feature

- A feature belongs to the component that owns its **data and lifecycle**, not the page it appears on.
  Most page capabilities belong to an `application-service`.
- Use `frontend-surface` only for presentation or navigation with no business authority. When the
  project allows no separate frontend, never use it.
- A dashboard is a surface and a domain is a planning category: neither alone justifies a service.
  Never create one service per domain, dashboard or feature.
- `data-component`: a data store or dataset with its own lifecycle. `supporting-infrastructure`:
  shared technical capability (search index, object storage, cache, broker, identity provider). When
  features need one, propose it with its consumers even if no feature maps to it.
- **Naming is shared across batches.** Other leases map other batches at the same time and only codes
  connect them: reuse a domain's code when that domain is the authority; coin a new lowercase
  kebab-case code only for a real boundary no domain covers, named after the capability
  (`media-object-storage`), never after the batch.
- One code has one classification. Rationales are short and cite the fact or behaviour that decides.
- Record only relationships your features evidence; use `null` for an unknown endpoint and explain it.
  Never invent a component to fill an endpoint.

## Consolidator: the final plan

- The project rules are hard limits: the architecture pattern decides the shape, a backend limit caps
  application services, only accepted programming languages may be used. Keep smaller
  responsibilities as internal modules of a service; never drop features or weaken authority to fit.
- Merge source components only when their descriptions, data authority and lifecycle authority justify
  one boundary, never because of a similar name.
- Every required source component lands in exactly one service of the same classification.
  An application service needs feature evidence (or a stated planned exception); infrastructure needs
  concrete requirements and named consumers.
- Relationships use final codes, direction from producer to consumer evidence, one per pair and
  dependency type, `communicationMode` one of `sync`, `async`, `data`, `runtime`, `unknown`.
- Technology: prefer the listed configurations and cite the configuration id and title; prefer
  PostgreSQL for relational data unless the evidence needs otherwise; name unresolved deployment
  choices as warnings, not as invented hosts.
- Resolve every listed reference binding to a final component, or to `null` with a concrete reason.

## Quality checks before submit

- Every input feature key appears exactly once; no UUIDs where short keys are expected.
- Every code you use has a proposal or a service entry; no orphan relationship endpoints.
- Run the check or validate script the instructions name with `grow_exec` and fix every problem it
  lists; never edit validators or context files.
- Do not invent product facts. Put genuinely unresolved facts in warnings.
- An unresolved fact that changes the design is a question to the owner: `grow_ask_owner`, never your chat.
  The consolidator asks it once; a mapper asks only when its batch cannot be mapped without the answer.

## Saving

- Mapper leases only write their batch file and pass its validator; the workflow merges them.
- When the instructions say to persist the plan (the consolidator or a single System Design node), do it
  with the node tool they name, through `grow_call_node_tool`, with arguments that match its
  `inputSchema`; then submit the output. Check the tool's `result` (for example a saved-design receipt)
  and read the design back with `grow_get_system_design` when the instructions allow it.
- Your workspace files are in the run's sandbox: pass `workspace.sandboxId` as `sandboxId` on every
  workspace tool call.

After the System Design is accepted, the owner approves it (and freezes the stack) in User Panel.
