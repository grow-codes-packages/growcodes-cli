/**
 * Wire types of the Grow Codes harness contract that the CLI uses.
 *
 * `contract/harness.ts` is a vendored snapshot of the Platform's harness
 * contract; `test/contract.test.ts` fails when these types drift from it, and
 * `scripts/check-openapi.mjs` checks the routes against the live Platform
 * OpenAPI document.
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

/** Credential kinds accepted by the Platform API guard. */
export type PlatformCredentialKind =
  'api_key' | 'harness_oauth' | 'harness_personal';

/** Token prefixes. Tokens are opaque and HMAC-hashed at rest. */
export const HARNESS_TOKEN_PREFIXES = {
  oauthAccess: 'grow_hat_',
  oauthRefresh: 'grow_hrt_',
  personal: 'grow_hpt_',
} as const;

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
  ownerAnswerPending: 'owner_answer_pending',
  ownerQuestionNotFound: 'owner_question_not_found',
  ownerQuestionLimit: 'owner_question_limit',
} as const;

/** Headers the MCP server and CLI send so the audit log can attribute calls. */
export const HARNESS_CLIENT_HEADERS = {
  clientKind: 'x-grow-client-kind',
  clientName: 'x-grow-client-name',
  clientVersion: 'x-grow-client-version',
  mcpTool: 'x-grow-mcp-tool',
  mcpSession: 'x-grow-mcp-session',
} as const;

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

/** Effective harness access for a user (policy = kill switch + terms + plan). */
export interface HarnessAccessStatus {
  allowed: boolean;
  blockedReasons: HarnessAccessBlockedReason[];
  termsVersion: string;
  termsAcceptedVersion: string | null;
  entitlement: HarnessEntitlement;
}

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

/** One validation error of a submitted node output. */
export interface HarnessOutputError {
  path: string;
  message: string;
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
  parentLeaseId: string | null;
  runtime?: HarnessLeaseRuntime;
  status: HarnessLeaseStatus;
  attempt: number;
  holder: HarnessLeaseHolder | null;
  claimedAt: string | null;
  lastHeartbeatAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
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
  outputSchema: Record<string, unknown> | null;
  allowedTools: string[];
  /** Node tools callable through `POST .../harness/nodes/:leaseId/tools/:toolName`. */
  nodeTools: HarnessNodeToolDefinition[];
  workspace: {
    target: HarnessWorkspaceTarget;
    sandboxId: string | null;
    rootPath: string;
  };
  postChecks: string[];
  skillHint: string | null;
  /** Reasoning effort the project owner asked for (absent or null = no preference). */
  requestedEffort?: string | null;
  /**
   * Questions of this job to the project owner and earlier decisions of the
   * same step, oldest first. Absent from older servers.
   */
  ownerQuestions?: HarnessOwnerQuestion[];
}

/** A node tool exposed to the lease holder through the node-tool bridge. */
export interface HarnessNodeToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Body of `POST .../harness/nodes/:leaseId/tools/:toolName`. */
export interface HarnessNodeToolCallRequest {
  arguments: Record<string, unknown>;
}

/** Result of a node-tool bridge call. */
export interface HarnessNodeToolCallResult {
  ok: boolean;
  result: unknown;
  error?: { code: string; message: string } | null;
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
  nextLeaseId?: string | null;
}

/** Which runs `GET .../workflows/runs` returns. */
export type HarnessRunListStatus = 'active' | 'recent';

/** One root workflow run of a project. */
export interface HarnessRunSummary {
  executionId: string;
  workflowId: string;
  workflowName: string;
  stepKey: string | null;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  parentExecutionId: string | null;
  waitingForHarness: boolean;
  claimableLeases: number;
}

/** Response of `GET .../workflows/runs`. */
export interface HarnessRunList {
  runs: HarnessRunSummary[];
}

/** Body of `POST .../workflows/runs/:executionId/stop`. */
export interface HarnessStopRunRequest {
  confirm: true;
  reason?: string;
}

/** Response of a stop. */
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

/** Response of `GET .../harness/nodes/wait`. */
export interface HarnessWaitForWorkResult {
  leases: HarnessNodeLease[];
  timedOut: boolean;
  activeRuns: number;
  waitingForHarness: number;
}

/** Most leases one client may hold or claim in one call. */
export const HARNESS_MAX_PARALLEL_LEASES = 80;

/** Type of a lease event. */
export type HarnessLeaseEventType =
  'lease.claimable' | 'lease.claimed' | 'lease.closed';

/** Harness event stream (`GET /api/v1/platform/harness/events`, server-sent events). */
export const HARNESS_EVENT_STREAM = {
  path: '/api/v1/platform/harness/events',
  pingSeconds: 20,
  maxStreamSeconds: 15 * 60,
  retryMs: 3000,
} as const;

/** `ready` event of the harness event stream. */
export interface HarnessEventStreamReady {
  connectionId: string | null;
  projectIds: string[] | null;
  serverTime: string;
}

/** `snapshot` event: claimable leases (oldest first) and leases this credential holds. */
export interface HarnessEventSnapshot {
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

/** Body of `POST .../harness/nodes/claim-batch`. */
export interface HarnessClaimBatchRequest {
  max: number;
  leaseIds?: string[];
  includeSubtasks?: boolean;
}

/** Answer of a batch claim. */
export interface HarnessClaimBatchResult {
  claimed: HarnessClaimResult[];
  remaining: number;
}

/** Body of `POST .../harness/nodes/heartbeat-batch`. */
export interface HarnessHeartbeatBatchRequest {
  leaseIds: string[];
}

/** Answer of a batch heartbeat; `lost` leases are no longer held. */
export interface HarnessHeartbeatBatchResult {
  ok: string[];
  lost: Array<{ leaseId: string; status: HarnessLeaseStatus | 'not_found' }>;
  /** Leases of `ok` that wait for an answer of the project owner (absent from older servers). */
  waitingForOwner?: string[];
}

/** One sub-task a swarm lease holder splits its work into. */
export interface HarnessSubtaskSpec {
  title: string;
  prompt: string;
  outputSchema?: Record<string, unknown> | null;
  inputs?: Record<string, unknown>;
  /**
   * Role the instructions name for this worker, e.g. `project-build-developer`.
   * Lets Grow ask for that role's effort; grants nothing else.
   */
  agentRole?: string | null;
}

/** Body of `POST .../harness/nodes/:leaseId/subtasks` (max 80 per call, 200 per parent). */
export interface HarnessCreateSubtasksRequest {
  subtasks: HarnessSubtaskSpec[];
}

/** Answer of a sub-task creation. */
export interface HarnessCreateSubtasksResult {
  subtasks: HarnessNodeLease[];
}

/** One sub-task with its result, as read by the parent holder. */
export interface HarnessSubtaskState {
  lease: HarnessNodeLease;
  title: string;
  output: string | null;
}

/** Answer of `GET .../harness/nodes/:leaseId/subtasks`. */
export interface HarnessSubtaskList {
  parentLeaseId: string;
  subtasks: HarnessSubtaskState[];
  counts: { open: number; accepted: number; failed: number; cancelled: number };
}

/** How complete a project specification is. */
export type SpecificationReviewLevel = 'empty' | 'thin' | 'ok' | 'rich';

/** One missing or weak topic of a specification. */
export interface SpecificationReviewGap {
  topic: string;
  why: string;
}

/** Response of `GET .../specification/review`. */
export interface SpecificationReview {
  completeness: number;
  level: SpecificationReviewLevel;
  gaps: SpecificationReviewGap[];
  questions: string[];
  counts: {
    domains: number;
    facts: number;
    features: number;
    summaryChars: number;
  };
  describeDone: boolean;
}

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

/** Response of `POST .../workspace/exec`. */
export interface WorkspaceExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timedOut?: boolean;
  durationMs: number;
  /** Missing when the server or the target is too old to report it. */
  timing?: HarnessTiming;
}

/** Response of `PUT .../workspace/file`. */
export interface WorkspaceWriteResult {
  path: string;
  sha256: string;
  bytes: number;
  created: boolean;
  /** Missing when the server or the target is too old to report it. */
  timing?: HarnessTiming;
}
