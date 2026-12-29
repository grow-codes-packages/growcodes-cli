---
name: grow-database-design
description: "Judgment for Grow Codes database schema design - one schema per owning service, naming, standard columns, PostgreSQL types, foreign keys and cross-service references, indexes, feature coverage and integration tables, built from small files and checked with the node's validator. Use when a claimed node's skillHint is grow-database-design or the user asks about a project's database schema."
---

<!-- Grow Codes skills pack v1.12.0. Generated from skills/src/skills/grow-database-design.md by skills/scripts/build.mjs: edit the source, then run node skills/scripts/build.mjs. -->

# Grow database design

The Design database step proposes the relational schema for the saved System Design and the
project's features. The schema is a **proposal**: it is published as an artifact, reviewed by the
owner in User Panel (Review database) and applied by the server (Deploy database). Your harness only
does the AI nodes. Work them with the `grow-work-next-step` skill and follow the `grow-safety` skill; the node instructions, the workspace
files they name and `outputSchema` define the exact format. Read the current design with
`grow_get_database_schema` and the services with `grow_get_system_design` when you need them.

## Topology

- One database entry per relational data store that application services write (a `data`
  relationship in the System Design). Never invent databases and never merge services into one schema.
- Each application service that writes a relational store owns exactly **one** schema in it, named as
  the System Design names it. Frontends, gateways, brokers and providers own no schemas.
- A non-application writer (for example an identity provider) is externally managed: do not design
  its tables. Services without relational data and non-relational stores (cache, search, object
  storage) are listed with a reason, never given SQL tables.

## Tables and columns

- Names: lowercase `snake_case`, at most 63 characters, no reserved words (`user`, `order`, `group`);
  plural table names, descriptive column names.
- Standard columns on every table: `id uuid` primary key with default `gen_random_uuid()`,
  `created_at` and `updated_at timestamptz not null default now()`, nullable `deleted_at` for soft
  delete (unless the instructions say otherwise).
- Types: `uuid`, `text`, `citext`, `boolean`, integers, `numeric(p,s)`, `date`, `timestamptz`,
  `interval`, `jsonb`, `bytea`, enums. Never `timestamp` without time zone, `json`, `serial` or
  `money`. Money is `numeric(p,s)` plus a currency column. `jsonb` only for genuinely unstructured data.
- Defaults are SQL: quote literals (`'draft'`), `true`/`false`, `now()`. An enum default is one of
  the enum's values.

## Relationships and indexes

- Foreign keys stay inside the same schema, point to `id` or a single-column unique key, match the type
  and state `onDelete`. A reference to another service's table is a **logical id** listed as a
  cross-service reference (no cross-schema foreign key).
- Every foreign key or cross-service reference column leads an index. Add indexes only for real access
  paths (lookups, dashboard filters, worker queues, search), each with a rationale naming the query.
  Unique indexes are partial (`WHERE deleted_at IS NULL`) when rows are soft-deleted.
- Async relationships in the System Design justify an outbox table in the publisher and an
  idempotent inbox in consumers; dashboards' read models are projection tables of the service that
  builds them.

## Coverage and compliance

- Every feature key appears in the coverage exactly once: the tables that store or read its state,
  or no tables with a concrete reason (pure navigation, client-side state). Read each feature's specs:
  they decide columns, statuses, constraints and history.
- Every entity or association table serves at least one feature.
- Honour the project's data residency and language settings (consent, retention, audit tables when
  personal-data rules apply; translation tables only when multi-language is required).

## How to work

- Read the context file with small scripts (`grow_exec` with `node` or `jq`) and write focused
  summaries; never print a whole large file.
- Write one table per file and let the workflow's assemble or validate script merge them; change big
  JSON files with short scripts, not by rewriting them.
- Decide names, types and indexes yourself. In a claimed job, ask with `grow_ask_owner` (never in your
  chat) when a choice changes what the product keeps or allows and neither the features nor the
  specification decide it, for example how long personal data is kept.
- Run the validator the instructions name until it reports no problems. Never edit the context or the
  scripts, never run SQL against a live database, never create migrations: the workflow publishes and
  deploys.
- Keep intermediate files so an interrupted lease can resume without redoing finished work.
- The workspace directory the instructions name is in the run's sandbox: pass `workspace.sandboxId` as
  `sandboxId` on every `grow_read_file`, `grow_write_file`, `grow_update_file` and `grow_exec` call.
- When the instructions say to save the design (or its review result), call the node tool they name
  through `grow_call_node_tool`, with arguments matching its `inputSchema`, check `ok` and `result`,
  and only then submit the output. Never write schema records any other way.
