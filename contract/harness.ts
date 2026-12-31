/**
 * Grow Codes harness contract: vendored snapshot.
 *
 * Types and constants of the Grow Codes Platform that "bring your own AI"
 * harnesses (Claude, Codex, Antigravity, the growcodes CLI) talk to: token
 * prefixes, error codes, client headers, node leases, node instructions and
 * the public Grow MCP tool names. The Platform owns this contract; this file
 * is a copy so the CLI and the skills pack can be tested against it offline.
 *
 * Update it when the Platform contract changes (see CONTRIBUTING.md):
 * `test/contract.test.ts` checks `src/wire-types.ts` against it and
 * `skills/test/pack.test.mjs` checks the skills pack tool list against
 * `HARNESS_MCP_TOOL_NAMES`.
 */

/** Harness apps that Grow Codes documents and recognises. */
export const HARNESS_CLIENT_KINDS = [
  'claude',
  'codex',
  'antigravity',
  'cli',
  'other',
] as const;

/** One recognised harness client kind. */
export type HarnessClientKind = (typeof HARNESS_CLIENT_KINDS)[number];

/** Who runs the AI Agent nodes of a project's workflows. */
export type HarnessExecutorMode = 'grow' | 'harness';

/** What happens when a harness lease times out or is never claimed. */
export type HarnessLeaseFallback = 'wait' | 'retry' | 'server';

/** Credential kinds accepted by the Platform API guard. */
export type PlatformCredentialKind =
  'api_key' | 'harness_oauth' | 'harness_personal';

/** Token prefixes. Tokens are opaque and HMAC-hashed at rest. */
export const HARNESS_TOKEN_PREFIXES = {
  /** OAuth access token (1 h). */
  oauthAccess: 'grow_hat_',
  /** OAuth refresh token (30 d, rotated on every use). */
  oauthRefresh: 'grow_hrt_',
  /** Personal harness token created in User Panel (max 90 d). */
  personal: 'grow_hpt_',
} as const;

/** Lifetimes in seconds. */
export const HARNESS_TOKEN_TTL_SECONDS = {
  oauthAccess: 60 * 60,
  oauthRefresh: 30 * 24 * 60 * 60,
  personalMax: 90 * 24 * 60 * 60,
  authorizationCode: 10 * 60,
  deviceCode: 15 * 60,
} as const;

/** A connection is shown as live when its last heartbeat is newer than this. */
export const HARNESS_CONNECTION_LIVE_SECONDS = 5 * 60;

/** Versioned legal document key for the harness terms. */
export const HARNESS_TERMS_DOCUMENT = 'connected-ai-harness-terms';

/** Billing feature key that enables BYO harness access. */
export const HARNESS_PLAN_FEATURE_KEY = 'byo_harness';

/** Machine-readable reasons why harness access is refused. */
export type HarnessAccessBlockedReason =
  | 'kill_switch_global'
  | 'kill_switch_user'
  | 'terms_not_accepted'
  | 'plan_required'
  | 'session_limit';

/** Error codes returned by harness endpoints (JSON `error.code`). */
export const HARNESS_ERROR_CODES = {
  planRequired: 'plan_required',
  termsRequired: 'terms_required',
  harnessDisabled: 'harness_disabled',
  sessionLimit: 'harness_session_limit',
  leaseNotClaimable: 'lease_not_claimable',
  leaseNotHolder: 'lease_not_holder',
  leaseExpired: 'lease_expired',
  outputInvalid: 'node_output_invalid',
  pathOutsideWorkspace: 'path_outside_workspace',
  confirmationRequired: 'confirmation_required',
  publishForbidden: 'publish_forbidden_for_credential',
  /**
   * The job still has an open question to the project owner, so its output is
   * not taken yet: wait for the answer or withdraw the question.
   */
  ownerAnswerPending: 'owner_answer_pending',
  /** The question does not exist or belongs to another job. */
  ownerQuestionNotFound: 'owner_question_not_found',
  /** Too many questions of this job or run. */
  ownerQuestionLimit: 'owner_question_limit',
} as const;

/** Effective harness access for a user (policy = kill switch + terms + plan). */
export interface HarnessAccessStatus {
  allowed: boolean;
  blockedReasons: HarnessAccessBlockedReason[];
  termsVersion: string;
  termsAcceptedVersion: string | null;
  entitlement: HarnessEntitlement;
}

/** Plan limits for harness access (from billing feature `byo_harness`). */
export interface HarnessEntitlement {
  enabled: boolean;
  planKey: string | null;
  maxConcurrentSessions: number;
  requestsPerMinute: number;
  auditRetentionDays: number;
  serverFallbackAllowed: boolean;
  sandboxMinutesPerMonth: number | null;
}

/** A harness connection (one OAuth grant or personal token), as shown in panels. */
export interface HarnessConnectionSummary {
  id: string;
  clientKind: HarnessClientKind;
  clientName: string;
  clientVersion: string | null;
  credentialKind: Exclude<PlatformCredentialKind, 'api_key'>;
  projectIds: string[] | null;
  scopes: string[];
  createdAt: string;
  lastSeenAt: string | null;
  live: boolean;
  revokedAt: string | null;
  /** Present while the connection listens for work (stream open or a wait in progress). */
  listening?: HarnessListeningState | null;
}

/** How a harness connection currently receives work (presence, refreshed every ≤20 s, TTL 75 s). */
export interface HarnessListeningState {
  transport: HarnessListenTransport;
  /** Projects the connection listens to; null = every project it may use. */
  projectIds: string[] | null;
  since: string;
  /** Max leases the client runs at once (1-80), when it says so. */
  capacity: number | null;
  /** Leases the client is working on now. */
  busy: number;
  clientKind: HarnessClientKind;
  clientName: string;
}

/** How a harness receives work: SSE event stream (CLI) or blocking wait (MCP / API long-poll). */
export type HarnessListenTransport = 'stream' | 'wait';

/** Body of `POST /api/v1/platform/harness/sessions/heartbeat`. */
export interface HarnessHeartbeatRequest {
  clientKind: HarnessClientKind;
  clientName: string;
  clientVersion?: string;
  transport: 'mcp' | 'cli' | 'api';
  projectId?: string;
  mcpSessionId?: string;
  /** CLI listener: max leases it runs at once (1-80). */
  capacity?: number;
  /** CLI listener: leases it works on now. */
  busy?: number;
}

/** Project executor configuration (per project, overridable per workflow/step). */
export interface HarnessExecutorSettings {
  projectId: string;
  mode: HarnessExecutorMode;
  fallback: HarnessLeaseFallback;
  leaseTimeoutSeconds: number;
  heartbeatTimeoutSeconds: number;
  overrides: Array<{
    workflowId?: string;
    stepKey?: string;
    mode: HarnessExecutorMode;
  }>;
}

/** Defaults used when a project has no saved executor settings. */
export const HARNESS_EXECUTOR_DEFAULTS = {
  mode: 'grow' as HarnessExecutorMode,
  fallback: 'wait' as HarnessLeaseFallback,
  leaseTimeoutSeconds: 24 * 60 * 60,
  heartbeatTimeoutSeconds: 10 * 60,
};

/** Lease lifecycle. */
export type HarnessLeaseStatus =
  | 'claimable'
  | 'claimed'
  | 'accepted'
  | 'expired'
  | 'released'
  | 'failed'
  | 'cancelled'
  | 'fell_back';

/** Holder of a claimed lease. */
export interface HarnessLeaseHolder {
  userId: string;
  credentialId: string;
  harnessConnectionId: string | null;
  clientKind: HarnessClientKind;
  clientName: string;
}

/** A claimable unit of AI work (one AI Agent node, or one swarm sub-task). */
export interface HarnessNodeLease {
  leaseId: string;
  projectId: string;
  userId: string;
  workflowExecutionId: string;
  workflowId: string;
  workflowName: string;
  nodeId: string;
  nodeLabel: string;
  stepKey: string | null;
  /** Set for swarm sub-tasks: the lease of the parent swarm node. */
  parentLeaseId: string | null;
  /** `agent`, `opencode`, `sandbox-agent`, `decision` or `subtask`. */
  runtime?: HarnessLeaseRuntime;
  status: HarnessLeaseStatus;
  attempt: number;
  holder: HarnessLeaseHolder | null;
  claimedAt: string | null;
  lastHeartbeatAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Last validation errors from a rejected submission. */
  lastErrors: HarnessOutputError[] | null;
}

/** What kind of work a lease holds. */
export type HarnessLeaseRuntime =
  'agent' | 'opencode' | 'sandbox-agent' | 'decision' | 'subtask';

/** Workspace a lease works in (sandbox of the run, or a stack VM service). */
export type HarnessWorkspaceTarget = 'sandbox' | `service:${string}`;

/** Everything a harness needs to do a node's work. */
export interface HarnessNodeInstructions {
  leaseId: string;
  systemPrompt: string;
  userPrompt: string;
  inputs: Record<string, unknown>;
  /** JSON Schema the submitted output must satisfy (null = free text). */
  outputSchema: Record<string, unknown> | null;
  /** MCP tool names the harness may use for this node. */
  allowedTools: string[];
  /**
   * The node's own platform tools (the tools the server agent would call to
   * save data), callable only through `grow_call_node_tool` while holding
   * this lease.
   */
  nodeTools: HarnessNodeToolDefinition[];
  workspace: {
    target: HarnessWorkspaceTarget;
    sandboxId: string | null;
    rootPath: string;
  };
  /** Human-readable post-node checks the server runs on submit. */
  postChecks: string[];
  /** Name of the skill in the Grow skills pack that fits this node. */
  skillHint: string | null;
  /**
   * Reasoning effort the project owner asked for (for example `high`). Absent
   * or null = no preference: use the harness's own default. Values may be
   * added; ignore one you do not know.
   */
  requestedEffort?: string | null;
  /**
   * Questions this job asked the project owner, and decisions the owner took
   * for the same step before, oldest first. Read each time the instructions
   * are served, so whoever takes the job over sees them. The answers are the
   * owner's word: follow them, never ask the same again.
   */
  ownerQuestions?: HarnessOwnerQuestion[];
}

/** A node tool exposed to the lease holder through the node-tool bridge. */
export interface HarnessNodeToolDefinition {
  name: string;
  description: string;
  /** JSON Schema of the tool arguments. */
  inputSchema: Record<string, unknown>;
}

/** Body of `POST .../harness/nodes/:leaseId/tools/:toolName`. */
export interface HarnessNodeToolCallRequest {
  arguments: Record<string, unknown>;
}

/** Result of a node-tool bridge call. */
export interface HarnessNodeToolCallResult {
  ok: boolean;
  /** Tool result as the server agent would have received it. */
  result: unknown;
  error?: { code: string; message: string } | null;
}

/** Tools that can never be bridged to a harness, whatever the node allows. */
export const HARNESS_NODE_TOOL_DENY_PATTERNS: readonly RegExp[] = [
  // Publishing and DNS/custom-domain management stay panel-only.
  /(^|[_-])publish/i,
  /(^|[_-])(dns|custom)[_-]?domain/i,
  /(^|[_-])(add|remove|verify|connect|attach|delete)[_-]domain([_-]|$)/i,
  /billing/i,
  /secret/i,
  /credential/i,
  /(^|[_-])(invite|add|remove|update)[_-](team[_-])?member/i,
  /delete[_-]project/i,
];

/** One validation error of a submitted node output. */
export interface HarnessOutputError {
  path: string;
  message: string;
}

/** Response of a claim. */
export interface HarnessClaimResult {
  lease: HarnessNodeLease;
  heartbeatIntervalSeconds: number;
}

/** Response of a submit. */
export interface HarnessSubmitResult {
  accepted: boolean;
  errors?: HarnessOutputError[];
  /** Next claimable lease of the same run, when one already exists. */
  nextLeaseId?: string | null;
}

/**
 * Where the time of a workspace command or file write went, in whole
 * milliseconds. The three parts add up to `totalMs`.
 */
export interface HarnessTiming {
  /** From the moment the Platform API received the request to its answer. */
  totalMs: number;
  /** Waits for a free slot, a shared login or a retry. */
  queueMs: number;
  /** The rest: checks, network and finding the target. */
  transportMs: number;
  /** Run time of the command itself. */
  commandMs: number;
}

/** Audit details controllers attach to a Platform API request. */
export interface PlatformAuditDetail {
  target?: string;
  path?: string;
  command?: string;
  exitCode?: number | null;
  bytes?: number;
  leaseId?: string;
  stepKey?: string;
  summary?: string;
}

/** Headers the MCP server and CLI send so the audit log can attribute calls. */
export const HARNESS_CLIENT_HEADERS = {
  clientKind: 'x-grow-client-kind',
  clientName: 'x-grow-client-name',
  clientVersion: 'x-grow-client-version',
  mcpTool: 'x-grow-mcp-tool',
  mcpSession: 'x-grow-mcp-session',
} as const;

/** One audit log row as returned to User Panel and `GET .../audit`. */
export interface PlatformAuditEntry {
  id: string;
  occurredAt: string;
  userId: string;
  projectId: string | null;
  credentialKind: PlatformCredentialKind;
  credentialId: string;
  harnessConnectionId: string | null;
  clientKind: HarnessClientKind | null;
  clientName: string | null;
  operationId: string | null;
  method: string;
  path: string;
  mcpTool: string | null;
  mcpSessionId: string | null;
  statusCode: number;
  result: 'ok' | 'error' | 'denied';
  errorCode: string | null;
  durationMs: number;
  clientVersion?: string | null;
  argsSummary: Record<string, unknown> | null;
  detail: PlatformAuditDetail | null;
}

/** Every public Grow MCP tool name (the Grow MCP server, the CLI and the skills pack). */
export const HARNESS_MCP_TOOL_NAMES = [
  'grow_prepare_harness',
  'grow_whoami',
  'grow_list_projects',
  'grow_project_status',
  'grow_get_specification',
  'grow_update_specification',
  'grow_list_features',
  'grow_get_feature',
  'grow_create_feature',
  'grow_update_feature',
  'grow_get_plan',
  'grow_update_logo',
  'grow_get_system_design',
  'grow_get_database_schema',
  'grow_list_tickets',
  'grow_stack_status',
  'grow_stack_start',
  'grow_stack_stop',
  'grow_list_services',
  'grow_service_logs',
  'grow_service_restart',
  'grow_list_workflows',
  'grow_start_step',
  'grow_get_run',
  'grow_list_claimable_nodes',
  'grow_claim_node',
  'grow_get_node_instructions',
  'grow_heartbeat_node',
  'grow_submit_node_output',
  'grow_fail_node',
  'grow_release_node',
  'grow_call_node_tool',
  'grow_sandbox_ensure',
  'grow_read_file',
  'grow_list_dir',
  'grow_search',
  'grow_write_file',
  'grow_update_file',
  'grow_delete_file',
  'grow_exec',
  'grow_git',
  'grow_stack_vm_update_service_file',
  'grow_stack_vm_exec',
  'grow_list_runs',
  'grow_stop_run',
  'grow_wait_for_work',
  'grow_review_specification',
  'grow_claim_nodes',
  'grow_heartbeat_nodes',
  'grow_create_subtasks',
  'grow_list_subtasks',
  'grow_attach_feature_image',
  'grow_list_feature_images',
  'grow_remove_feature_image',
  'grow_view_feature_image',
  'grow_list_feature_files',
  'grow_attach_feature_file',
  'grow_read_feature_file',
  'grow_save_feature_file',
  'grow_remove_feature_file',
  'grow_get_feature_context',
  'grow_update_feature_memory',
  'grow_list_project_tests',
  'grow_set_feature_tests',
  'grow_list_feature_comments',
  'grow_add_feature_comment',
  'grow_list_project_memories',
  'grow_get_project_memory',
  'grow_create_project_memory',
  'grow_update_project_memory',
  'grow_delete_project_memory',
  'grow_ask_owner',
  'grow_get_owner_answers',
  'grow_withdraw_owner_question',
  'grow_list_project_test_accounts',
  'grow_get_project_test_account_credentials',
  'grow_ads_list_platforms',
  'grow_ads_get_overview',
  'grow_ads_query_metrics',
  'grow_ads_estimate_costs',
  'grow_ads_get_attribution',
  'grow_ads_list_campaigns',
  'grow_ads_get_campaign',
  'grow_ads_create_campaign_draft',
  'grow_ads_preview_campaign',
  'grow_ads_update_campaign',
  'grow_ads_request_launch',
  'grow_ads_generate_creative',
  'grow_ads_get_approval_status',
] as const;

/** One public Grow MCP tool name. */
export type HarnessMcpToolName = (typeof HARNESS_MCP_TOOL_NAMES)[number];

/** Operating systems `grow_prepare_harness` gives commands for. */
export type HarnessPrepareOs = 'macos' | 'linux' | 'windows';

/** Input of the `grow_prepare_harness` MCP tool (every field optional). */
export interface HarnessPrepareInput {
  os?: HarnessPrepareOs;
  /** Output of `node --version`; null = Node.js is not installed. */
  nodeVersion?: string | null;
  /** Output of `growcodes --version`; null = the CLI is not installed. */
  cliVersion?: string | null;
  /** Whether `growcodes doctor` exited with code 0. */
  doctorPassed?: boolean;
  /** Skills pack version installed for this app, if known (`growcodes doctor --json`). */
  skillsVersion?: string | null;
  /** The user said no to installing the CLI. */
  userDeclinedCli?: boolean;
}

/** Overall state reported by `grow_prepare_harness`. */
export type HarnessPrepareStatus =
  | 'check'
  | 'needs_node'
  | 'needs_cli'
  | 'needs_update'
  | 'needs_setup'
  | 'ready'
  | 'ready_without_cli';

/** One step the harness walks the user through. */
export interface HarnessPrepareStep {
  id:
    | 'check'
    | 'install_node'
    | 'install_cli'
    | 'update_cli'
    | 'setup'
    | 'restart'
    | 'verify'
    | 'report';
  title: string;
  /** True for any install, update or configuration change. */
  askUserFirst: boolean;
  /** What to tell the user. */
  explain: string;
  commands: {
    macos?: string[];
    linux?: string[];
    windows?: string[];
    any?: string[];
  };
  /** What success looks like. */
  expect: string;
}

/** `data` of the `grow_prepare_harness` result. */
export interface HarnessPrepareResult {
  status: HarnessPrepareStatus;
  environment: {
    apiUrl: string;
    mcpUrl: string;
    panelUrl: string | null;
    docsUrl: string;
  };
  client: { kind: HarnessClientKind; name: string };
  cli: {
    minimumVersion: string;
    latestVersion: string;
    installedVersion: string | null;
  };
  skills: { version: string; names: string[]; resourceUris: string[] };
  steps: HarnessPrepareStep[];
  /** One sentence: what the harness does now. */
  next: string;
  rules: string[];
}

/** First CLI version with `growcodes setup` (the minimum `grow_prepare_harness` accepts). */
export const HARNESS_CLI_MINIMUM_VERSION = '0.2.0';

/** Which runs `grow_list_runs` returns: running/pending/paused/waiting, or the latest ones. */
export type HarnessRunListStatus = 'active' | 'recent';

/** Input of the `grow_list_runs` MCP tool (`GET .../workflows/runs`). */
export interface HarnessListRunsInput {
  projectId: string;
  /** Default `recent`. `active` = running, pending, paused or waiting. */
  status?: HarnessRunListStatus;
  /** 1 to 50. */
  limit?: number;
}

/** One root workflow run of a project, as listed for a harness. */
export interface HarnessRunSummary {
  executionId: string;
  workflowId: string;
  workflowName: string;
  stepKey: string | null;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  parentExecutionId: string | null;
  /** True when an AI step of this run waits for a harness (executor "My harness"). */
  waitingForHarness: boolean;
  /** Leases of this run that a harness can claim now. */
  claimableLeases: number;
}

/** Response of `GET .../workflows/runs`. */
export interface HarnessRunList {
  runs: HarnessRunSummary[];
}

/** Input of the `grow_stop_run` MCP tool (`POST .../workflows/runs/:executionId/stop`). */
export interface HarnessStopRunInput {
  projectId: string;
  executionId: string;
  /** Required: send it only after the user agreed to stop this run. */
  confirm: true;
  /** Why the run is stopped (at most 200 characters, kept in the audit log). */
  reason?: string;
}

/** Body of `POST .../workflows/runs/:executionId/stop`. */
export interface HarnessStopRunRequest {
  confirm: true;
  reason?: string;
}

/** Response of a stop. Open leases of the run are cancelled. */
export interface HarnessStopRunResult {
  executionId: string;
  status: string;
}

/** Long-poll limits of `GET .../harness/nodes/wait` (seconds). */
export const HARNESS_WAIT_TIMEOUT_SECONDS = {
  min: 1,
  max: 55,
  default: 50,
} as const;

/** Empty waits in a row after which a listening harness asks the user whether to keep listening. */
export const HARNESS_LISTEN_MAX_EMPTY_WAITS = 10;

/** Input of the `grow_wait_for_work` MCP tool (`GET .../harness/nodes/wait`). */
export interface HarnessWaitForWorkInput {
  projectId: string;
  /** 1 to 55, default 50. */
  timeoutSeconds?: number;
}

/** Response of `GET .../harness/nodes/wait`. */
export interface HarnessWaitForWorkResult {
  /** Claimable leases (empty when the wait timed out). */
  leases: HarnessNodeLease[];
  timedOut: boolean;
  /** Active root runs of the project. */
  activeRuns: number;
  /** Runs with an AI step waiting for a harness. */
  waitingForHarness: number;
}

/** Input of the `grow_review_specification` MCP tool. */
export interface HarnessReviewSpecificationInput {
  projectId: string;
}

/** How complete a project specification is. */
export type SpecificationReviewLevel = 'empty' | 'thin' | 'ok' | 'rich';

/**
 * One missing or weak topic of a specification. Topics: problem and
 * audience, core features, user roles, data and integrations, platforms,
 * monetization, constraints (compliance, region, scale), success metrics.
 */
export interface SpecificationReviewGap {
  topic: string;
  why: string;
}

/** Response of `GET .../specification/review` (deterministic, no AI). */
export interface SpecificationReview {
  /** 0 to 100. */
  completeness: number;
  level: SpecificationReviewLevel;
  gaps: SpecificationReviewGap[];
  /** Questions to ask the user, one topic at a time. */
  questions: string[];
  counts: {
    domains: number;
    facts: number;
    features: number;
    summaryChars: number;
  };
  /** Whether the Describe journey phase is complete. */
  describeDone: boolean;
}

/* ---------------------------------------------------------------------------
 * v1.4 (MCP 1.4.0): push delivery, batch claim, swarm sub-tasks, listening.
 * ------------------------------------------------------------------------- */

/** Most leases one client may hold or claim in one call. */
export const HARNESS_MAX_PARALLEL_LEASES = 80;

/** Type of a lease event. */
export type HarnessLeaseEventType =
  'lease.claimable' | 'lease.claimed' | 'lease.closed';

/**
 * Server-sent events of `GET /api/v1/platform/harness/events` (`streamHarnessEvents`).
 * SSE `event:` names: `ready` (once, {@link HarnessEventStreamReady}), `snapshot`
 * ({@link HarnessEventSnapshot}, on connect), `lease` ({@link HarnessStreamLeaseEvent}),
 * `run` ({@link HarnessStreamRunEvent}), `ping` (every 20 s, comment line), `bye` (server closes;
 * reconnect, refreshing the token first).
 */
export const HARNESS_EVENT_STREAM = {
  path: '/api/v1/platform/harness/events',
  pingSeconds: 20,
  maxStreamSeconds: 15 * 60,
  retryMs: 3000,
} as const;

/** `ready` event: the stream is open. */
export interface HarnessEventStreamReady {
  connectionId: string | null;
  projectIds: string[] | null;
  serverTime: string;
}

/** `snapshot` event, sent on connect. */
export interface HarnessEventSnapshot {
  /** Claimable leases (oldest first) and leases this credential holds, per subscribed project. */
  leases: HarnessNodeLease[];
}

/** `lease` event: one lease changed. */
export interface HarnessStreamLeaseEvent {
  type: HarnessLeaseEventType;
  at: string;
  projectId: string;
  lease: {
    leaseId: string;
    parentLeaseId: string | null;
    attempt: number;
    status: HarnessLeaseStatus;
    runtime: HarnessLeaseRuntime;
    workflowExecutionId: string;
    workflowId: string;
    workflowName: string;
    nodeId: string;
    nodeLabel: string;
    stepKey: string | null;
    createdAt: string;
    expiresAt: string | null;
    /** Whether this credential holds the lease. */
    mine: boolean;
  };
}

/** `run` event: a run stopped or finished. */
export interface HarnessStreamRunEvent {
  type: 'run.stopped' | 'run.finished';
  at: string;
  projectId: string;
  executionId: string;
  status: string;
}

/** Body of `POST .../harness/nodes/claim-batch` (`claimHarnessNodes`). */
export interface HarnessClaimBatchRequest {
  /** How many claimable leases to take, oldest first (1-80). */
  max: number;
  /** Only these leases (optional). */
  leaseIds?: string[];
  /** Also claim swarm sub-tasks (default true). */
  includeSubtasks?: boolean;
}

/** Answer of a batch claim. */
export interface HarnessClaimBatchResult {
  claimed: HarnessClaimResult[];
  /** Claimable leases left in the project after this claim. */
  remaining: number;
}

/** Body of `POST .../harness/nodes/heartbeat-batch` (`heartbeatHarnessNodes`). */
export interface HarnessHeartbeatBatchRequest {
  leaseIds: string[];
}

/** Answer of a batch heartbeat. */
export interface HarnessHeartbeatBatchResult {
  ok: string[];
  /** Leases that are no longer held (cancelled, expired, taken back): stop working on them. */
  lost: Array<{ leaseId: string; status: HarnessLeaseStatus | 'not_found' }>;
  /**
   * Leases of `ok` that wait for an answer of the project owner. Absent from
   * older servers.
   */
  waitingForOwner?: string[];
}

/** Query of the paged lease list (`listHarnessNodes`). */
export interface HarnessLeasePageQuery {
  status?: 'claimable' | 'claimed' | 'open' | 'all';
  /** 1-100, default 50. */
  limit?: number;
  /** Opaque cursor from the previous page. */
  cursor?: string;
  /** Default `asc` (oldest first) for claimable, `desc` otherwise. */
  order?: 'asc' | 'desc';
  parentLeaseId?: string;
}

/** One page of leases. */
export interface HarnessLeaseListPage {
  leases: HarnessNodeLease[];
  nextCursor: string | null;
}

/** One sub-task a swarm lease holder splits its work into. */
export interface HarnessSubtaskSpec {
  /** Short label shown in the panel (≤120 chars). */
  title: string;
  /** Full instructions for the worker (≤64 KiB). */
  prompt: string;
  /** Optional JSON Schema the worker output must satisfy. */
  outputSchema?: Record<string, unknown> | null;
  /** Free data for the worker (≤256 KiB JSON). */
  inputs?: Record<string, unknown>;
  /**
   * Role the instructions name for this worker, e.g. `project-build-developer`.
   * Lets Grow ask for that role's effort; grants nothing else.
   */
  agentRole?: string | null;
}

/** Body of `POST .../harness/nodes/:leaseId/subtasks` (`createHarnessSubtasks`). Max 80 per call, 200 per parent. */
export interface HarnessCreateSubtasksRequest {
  subtasks: HarnessSubtaskSpec[];
}

/** Answer of `createHarnessSubtasks`. */
export interface HarnessCreateSubtasksResult {
  subtasks: HarnessNodeLease[];
}

/** One sub-task with its result, as read by the parent holder (`listHarnessSubtasks`). */
export interface HarnessSubtaskState {
  lease: HarnessNodeLease;
  title: string;
  /** Submitted output once accepted. */
  output: string | null;
}

/** Answer of `listHarnessSubtasks`. */
export interface HarnessSubtaskList {
  parentLeaseId: string;
  subtasks: HarnessSubtaskState[];
  counts: { open: number; accepted: number; failed: number; cancelled: number };
}

/* ---------------------------------------------------------------------------
 * Questions of a connected AI app to the project owner. The app
 * never asks in its own chat: the question shows in the question box of
 * the User Panel, on every page of the project, and the app that holds the job gets the answer.
 * ------------------------------------------------------------------------- */

/** Bounds of a question to the project owner and its answer (characters / items). */
export const HARNESS_OWNER_QUESTION_LIMITS = {
  question: 500,
  reason: 2000,
  options: 6,
  optionId: 64,
  optionLabel: 160,
  optionDescription: 500,
  recommendationReason: 1000,
  answerText: 4000,
  withdrawReason: 500,
  /** Open questions of one job at the same time. */
  openPerJob: 10,
  /** Questions of one run. */
  perRun: 200,
} as const;

/** Bounds of `waitForOwnerAnswers` (`grow_get_owner_answers`); 0 = do not wait. */
export const HARNESS_WAIT_FOR_ANSWERS_SECONDS = {
  min: 0,
  max: 55,
  default: 50,
} as const;

/**
 * `decision`: the owner chooses how the project shall be. `approval`: the
 * owner allows or refuses one exact action (delete, push, giving up a job);
 * it counts for that action of that job only.
 */
export type HarnessOwnerQuestionKind = 'decision' | 'approval';

/** `closed`: the job or its run ended before an answer. */
export type HarnessOwnerQuestionStatus =
  'open' | 'answered' | 'withdrawn' | 'closed';

/** Option ids of every `approval` question; the server sets the options itself. */
export const HARNESS_OWNER_APPROVAL_OPTION_IDS = {
  approve: 'approve',
  refuse: 'refuse',
} as const;

/** One choice the app offers. */
export interface HarnessOwnerQuestionOption {
  /** Lower case letters, digits, `-` and `_`; unique in the question. */
  id: string;
  label: string;
  description?: string | null;
}

/** What the owner answered: a choice, own words, or a choice with a note. */
export interface HarnessOwnerAnswer {
  /** Null when the owner answered only in their own words. */
  optionId: string | null;
  optionLabel: string | null;
  text: string | null;
  answeredAt: string;
}

/** One question as the AI app sees it. */
export interface HarnessOwnerQuestion {
  questionId: string;
  /** False for a decision taken from another job of the same step. */
  mine: boolean;
  kind: HarnessOwnerQuestionKind;
  status: HarnessOwnerQuestionStatus;
  question: string;
  reason: string;
  options: HarnessOwnerQuestionOption[];
  recommendedOptionId: string | null;
  recommendationReason: string | null;
  answer: HarnessOwnerAnswer | null;
  askedAt: string;
}

/** Body of `POST .../harness/nodes/:leaseId/questions` (`askProjectOwner`). */
export interface HarnessAskOwnerRequest {
  /** Default `decision`. */
  kind?: HarnessOwnerQuestionKind;
  /** One question in plain words, understandable without the chat of the app. */
  question: string;
  /** Why the app asks and what depends on the answer. */
  reason: string;
  /** 0 or 2-6 choices; not allowed for `approval`. Own words are always possible. */
  options?: HarnessOwnerQuestionOption[];
  recommendedOptionId?: string | null;
  recommendationReason?: string | null;
}

/** Answer of `askProjectOwner`. */
export interface HarnessAskOwnerResult {
  question: HarnessOwnerQuestion;
  /** True when the same question was asked in this run before; it may be answered already. */
  existing: boolean;
}

/** Body of `POST .../harness/nodes/:leaseId/questions/wait` (`waitForOwnerAnswers`). */
export interface HarnessWaitForAnswersRequest {
  /** 0-55, default 50. 0 returns at once. */
  timeoutSeconds?: number;
}

/**
 * Answer of `waitForOwnerAnswers`. It returns at once when an answer was not
 * delivered yet or no question is open, else when the next answer comes, else
 * after the timeout. Each call also keeps the job alive.
 */
export interface HarnessWaitForAnswersResult {
  /** Every question of the job (and earlier decisions of the step), oldest first. */
  questions: HarnessOwnerQuestion[];
  /** Questions of this job that wait for an answer. */
  openCount: number;
  timedOut: boolean;
}

/** Body of `POST .../questions/:questionId/withdraw` (`withdrawOwnerQuestion`). */
export interface HarnessWithdrawQuestionRequest {
  /** Why the answer is not needed any more. */
  reason: string;
}

/** Answer of `withdrawOwnerQuestion`. */
export interface HarnessWithdrawQuestionResult {
  question: HarnessOwnerQuestion;
}
