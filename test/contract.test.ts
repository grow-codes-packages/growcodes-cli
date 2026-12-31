/**
 * Offline contract tests: the CLI's wire types against the vendored harness
 * contract (`contract/harness.ts`), the route list against the CLI sources,
 * and the standalone-package rule. The live check against the published
 * Platform OpenAPI document is `scripts/check-openapi.mjs` (CI job
 * `contract`), because it needs the network.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, expectTypeOf, it } from 'vitest';
import * as contract from '../contract/harness.js';
import { compareVersions } from '../src/commands/update.js';
import { VERSION } from '../src/version.js';
import * as local from '../src/wire-types.js';
import { inContract, routePattern } from './setup-routes.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

/** Parsed `contract/platform-routes.json`. */
const routes = JSON.parse(
  fs.readFileSync(path.join(root, 'contract', 'platform-routes.json'), 'utf8'),
) as {
  basePath: string;
  routes: Array<{ method: string; path: string }>;
  pendingRoutes?: Array<{ method: string; path: string }>;
};

describe('wire types mirror the vendored harness contract', () => {
  it('constants are identical', () => {
    expect(local.HARNESS_CLIENT_KINDS).toEqual(contract.HARNESS_CLIENT_KINDS);
    expect(local.HARNESS_TOKEN_PREFIXES).toEqual(
      contract.HARNESS_TOKEN_PREFIXES,
    );
    expect(local.HARNESS_ERROR_CODES).toEqual(contract.HARNESS_ERROR_CODES);
    expect(local.HARNESS_CLIENT_HEADERS).toEqual(
      contract.HARNESS_CLIENT_HEADERS,
    );
    expect(local.HARNESS_WAIT_TIMEOUT_SECONDS).toEqual(
      contract.HARNESS_WAIT_TIMEOUT_SECONDS,
    );
  });

  it('types are identical', () => {
    expectTypeOf<local.HarnessClientKind>().toEqualTypeOf<contract.HarnessClientKind>();
    expectTypeOf<local.PlatformCredentialKind>().toEqualTypeOf<contract.PlatformCredentialKind>();
    expectTypeOf<local.HarnessAccessBlockedReason>().toEqualTypeOf<contract.HarnessAccessBlockedReason>();
    expectTypeOf<local.HarnessEntitlement>().toEqualTypeOf<contract.HarnessEntitlement>();
    expectTypeOf<local.HarnessAccessStatus>().toEqualTypeOf<contract.HarnessAccessStatus>();
    expectTypeOf<local.HarnessHeartbeatRequest>().toEqualTypeOf<contract.HarnessHeartbeatRequest>();
    expectTypeOf<local.HarnessLeaseStatus>().toEqualTypeOf<contract.HarnessLeaseStatus>();
    expectTypeOf<local.HarnessLeaseHolder>().toEqualTypeOf<contract.HarnessLeaseHolder>();
    expectTypeOf<local.HarnessOutputError>().toEqualTypeOf<contract.HarnessOutputError>();
    expectTypeOf<local.HarnessNodeLease>().toEqualTypeOf<contract.HarnessNodeLease>();
    expectTypeOf<local.HarnessWorkspaceTarget>().toEqualTypeOf<contract.HarnessWorkspaceTarget>();
    expectTypeOf<local.HarnessNodeInstructions>().toEqualTypeOf<contract.HarnessNodeInstructions>();
    expectTypeOf<local.HarnessNodeToolDefinition>().toEqualTypeOf<contract.HarnessNodeToolDefinition>();
    expectTypeOf<local.HarnessNodeToolCallRequest>().toEqualTypeOf<contract.HarnessNodeToolCallRequest>();
    expectTypeOf<local.HarnessNodeToolCallResult>().toEqualTypeOf<contract.HarnessNodeToolCallResult>();
    expectTypeOf<local.HarnessClaimResult>().toEqualTypeOf<contract.HarnessClaimResult>();
    expectTypeOf<local.HarnessSubmitResult>().toEqualTypeOf<contract.HarnessSubmitResult>();
    expectTypeOf<local.HarnessTiming>().toEqualTypeOf<contract.HarnessTiming>();
    expectTypeOf<local.HarnessRunListStatus>().toEqualTypeOf<contract.HarnessRunListStatus>();
    expectTypeOf<local.HarnessRunSummary>().toEqualTypeOf<contract.HarnessRunSummary>();
    expectTypeOf<local.HarnessRunList>().toEqualTypeOf<contract.HarnessRunList>();
    expectTypeOf<local.HarnessStopRunRequest>().toEqualTypeOf<contract.HarnessStopRunRequest>();
    expectTypeOf<local.HarnessStopRunResult>().toEqualTypeOf<contract.HarnessStopRunResult>();
    expectTypeOf<local.HarnessWaitForWorkResult>().toEqualTypeOf<contract.HarnessWaitForWorkResult>();
    expectTypeOf<local.SpecificationReviewLevel>().toEqualTypeOf<contract.SpecificationReviewLevel>();
    expectTypeOf<local.SpecificationReviewGap>().toEqualTypeOf<contract.SpecificationReviewGap>();
    expectTypeOf<local.SpecificationReview>().toEqualTypeOf<contract.SpecificationReview>();
  });

  it('lists the 89 public MCP tools with the advertising tools last', () => {
    expect(contract.HARNESS_MCP_TOOL_NAMES).toHaveLength(89);
    expect(new Set(contract.HARNESS_MCP_TOOL_NAMES).size).toBe(89);
    expect(contract.HARNESS_MCP_TOOL_NAMES[0]).toBe('grow_prepare_harness');
    expect(contract.HARNESS_MCP_TOOL_NAMES.slice(-46, -13)).toEqual([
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
    ]);
    expect(contract.HARNESS_MCP_TOOL_NAMES.slice(-13)).toEqual([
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
    ]);
  });

  it('v1.4 constants and types: event stream, batch claim, sub-tasks', () => {
    expect(local.HARNESS_MAX_PARALLEL_LEASES).toBe(
      contract.HARNESS_MAX_PARALLEL_LEASES,
    );
    expect(local.HARNESS_MAX_PARALLEL_LEASES).toBe(80);
    expect(local.HARNESS_EVENT_STREAM).toEqual(contract.HARNESS_EVENT_STREAM);
    expect(
      routes.routes.some(
        (r) =>
          r.method === 'GET' &&
          `${routes.basePath}${r.path}` === contract.HARNESS_EVENT_STREAM.path,
      ),
    ).toBe(true);
    expectTypeOf<local.HarnessLeaseRuntime>().toEqualTypeOf<contract.HarnessLeaseRuntime>();
    expectTypeOf<local.HarnessLeaseEventType>().toEqualTypeOf<contract.HarnessLeaseEventType>();
    expectTypeOf<local.HarnessEventStreamReady>().toEqualTypeOf<contract.HarnessEventStreamReady>();
    expectTypeOf<local.HarnessEventSnapshot>().toEqualTypeOf<contract.HarnessEventSnapshot>();
    expectTypeOf<local.HarnessStreamLeaseEvent>().toEqualTypeOf<contract.HarnessStreamLeaseEvent>();
    expectTypeOf<local.HarnessStreamRunEvent>().toEqualTypeOf<contract.HarnessStreamRunEvent>();
    expectTypeOf<local.HarnessClaimBatchRequest>().toEqualTypeOf<contract.HarnessClaimBatchRequest>();
    expectTypeOf<local.HarnessClaimBatchResult>().toEqualTypeOf<contract.HarnessClaimBatchResult>();
    expectTypeOf<local.HarnessHeartbeatBatchRequest>().toEqualTypeOf<contract.HarnessHeartbeatBatchRequest>();
    expectTypeOf<local.HarnessHeartbeatBatchResult>().toEqualTypeOf<contract.HarnessHeartbeatBatchResult>();
    expectTypeOf<local.HarnessSubtaskSpec>().toEqualTypeOf<contract.HarnessSubtaskSpec>();
    expectTypeOf<local.HarnessCreateSubtasksRequest>().toEqualTypeOf<contract.HarnessCreateSubtasksRequest>();
    expectTypeOf<local.HarnessCreateSubtasksResult>().toEqualTypeOf<contract.HarnessCreateSubtasksResult>();
    expectTypeOf<local.HarnessSubtaskState>().toEqualTypeOf<contract.HarnessSubtaskState>();
    expectTypeOf<local.HarnessSubtaskList>().toEqualTypeOf<contract.HarnessSubtaskList>();
  });

  it('questions to the project owner: limits, option ids, types and routes', () => {
    expect(local.HARNESS_OWNER_QUESTION_LIMITS).toEqual(
      contract.HARNESS_OWNER_QUESTION_LIMITS,
    );
    expect(local.HARNESS_WAIT_FOR_ANSWERS_SECONDS).toEqual(
      contract.HARNESS_WAIT_FOR_ANSWERS_SECONDS,
    );
    expect(local.HARNESS_OWNER_APPROVAL_OPTION_IDS).toEqual(
      contract.HARNESS_OWNER_APPROVAL_OPTION_IDS,
    );
    expectTypeOf<local.HarnessOwnerQuestionKind>().toEqualTypeOf<contract.HarnessOwnerQuestionKind>();
    expectTypeOf<local.HarnessOwnerQuestionStatus>().toEqualTypeOf<contract.HarnessOwnerQuestionStatus>();
    expectTypeOf<local.HarnessOwnerQuestionOption>().toEqualTypeOf<contract.HarnessOwnerQuestionOption>();
    expectTypeOf<local.HarnessOwnerAnswer>().toEqualTypeOf<contract.HarnessOwnerAnswer>();
    expectTypeOf<local.HarnessOwnerQuestion>().toEqualTypeOf<contract.HarnessOwnerQuestion>();
    expectTypeOf<local.HarnessAskOwnerRequest>().toEqualTypeOf<contract.HarnessAskOwnerRequest>();
    expectTypeOf<local.HarnessAskOwnerResult>().toEqualTypeOf<contract.HarnessAskOwnerResult>();
    expectTypeOf<local.HarnessWaitForAnswersRequest>().toEqualTypeOf<contract.HarnessWaitForAnswersRequest>();
    expectTypeOf<local.HarnessWaitForAnswersResult>().toEqualTypeOf<contract.HarnessWaitForAnswersResult>();
    expectTypeOf<local.HarnessWithdrawQuestionRequest>().toEqualTypeOf<contract.HarnessWithdrawQuestionRequest>();
    expectTypeOf<local.HarnessWithdrawQuestionResult>().toEqualTypeOf<contract.HarnessWithdrawQuestionResult>();
    const base = '/api/v1/platform/projects/p1/harness/nodes/l1/questions';
    for (const path of [base, `${base}/wait`, `${base}/q1/withdraw`])
      expect(inContract('POST', path), path).toBe(true);
  });

  it('describes the inputs of the run, wait and review tools', () => {
    const list: contract.HarnessListRunsInput = {
      projectId: 'p',
      status: 'active',
      limit: 10,
    };
    const stop: contract.HarnessStopRunInput = {
      projectId: 'p',
      executionId: 'e',
      confirm: true,
      reason: 'user asked',
    };
    const wait: contract.HarnessWaitForWorkInput = {
      projectId: 'p',
      timeoutSeconds: contract.HARNESS_WAIT_TIMEOUT_SECONDS.default,
    };
    const review: contract.HarnessReviewSpecificationInput = {
      projectId: 'p',
    };
    expect([list, stop, wait, review].map((i) => i.projectId)).toEqual([
      'p',
      'p',
      'p',
      'p',
    ]);
    expect(contract.HARNESS_WAIT_TIMEOUT_SECONDS).toEqual({
      min: 1,
      max: 55,
      default: 50,
    });
    expect(contract.HARNESS_LISTEN_MAX_EMPTY_WAITS).toBe(10);
  });

  it('this CLI meets the minimum version grow_prepare_harness asks for', () => {
    expect(
      compareVersions(VERSION, contract.HARNESS_CLI_MINIMUM_VERSION),
    ).toBeGreaterThanOrEqual(0);
    const input: contract.HarnessPrepareInput = {
      os: 'windows',
      nodeVersion: null,
      cliVersion: VERSION,
      doctorPassed: true,
      skillsVersion: '1.2.0',
      userDeclinedCli: false,
    };
    expect(Object.keys(input)).toHaveLength(6);
  });

  it('the CLI source never imports the contract snapshot or another package by path', () => {
    const src = path.join(root, 'src');
    const files = fs
      .readdirSync(src, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.ts'));
    for (const file of files) {
      const text = fs.readFileSync(path.join(src, file), 'utf8');
      expect(text, file).not.toMatch(
        /from '[^']*contract\/|from '\.\.\/\.\.\/\.\.\//,
      );
    }
  });
});

describe('Platform API route contract', () => {
  it('lists each route once, with an upper-case method and an OpenAPI path', () => {
    const keys = routes.routes.map((r) => `${r.method} ${r.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const r of routes.routes) {
      expect(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).toContain(r.method);
      expect(r.path).toMatch(/^\/[a-z0-9/{}A-Z_-]+$/);
    }
    expect(routes.basePath).toBe('/api/v1/platform');
  });

  it('lists every pending route in routes too', () => {
    const keys = new Set(routes.routes.map((r) => `${r.method} ${r.path}`));
    for (const r of routes.pendingRoutes ?? [])
      expect(keys.has(`${r.method} ${r.path}`), r.path).toBe(true);
  });

  it('matches concrete paths and rejects others', () => {
    expect(
      routePattern('/projects/{projectId}/status').test(
        '/api/v1/platform/projects/p1/status',
      ),
    ).toBe(true);
    expect(inContract('GET', '/api/v1/platform/projects/p1/status')).toBe(true);
    expect(inContract('DELETE', '/api/v1/platform/projects/p1/status')).toBe(
      false,
    );
    expect(inContract('GET', '/api/v1/platform/projects/p1/members')).toBe(
      false,
    );
    expect(inContract('POST', '/api/v1/platform/oauth/token')).toBe(true);
  });
});

describe('scripts/check-openapi.mjs', () => {
  /**
   * Runs the check against a local OpenAPI document that serves `served`.
   *
   * @param served - Routes in the document.
   */
  function check(served: Array<{ method: string; path: string }>) {
    const paths: Record<string, Record<string, object>> = {};
    for (const r of served) {
      const full = `${routes.basePath}${r.path}`;
      paths[full] = { ...(paths[full] ?? {}), [r.method.toLowerCase()]: {} };
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growcodes-openapi-'));
    const file = path.join(dir, 'openapi.json');
    fs.writeFileSync(
      file,
      JSON.stringify({ info: { title: 'Test', version: '1' }, paths }),
    );
    const result = spawnSync(
      process.execPath,
      [path.join(root, 'scripts', 'check-openapi.mjs'), '--file', file],
      { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'false' } },
    );
    fs.rmSync(dir, { recursive: true, force: true });
    return {
      code: result.status,
      text: `${result.stdout}${result.stderr}`,
    };
  }

  const pending = new Set(
    (routes.pendingRoutes ?? []).map((r) => `${r.method} ${r.path}`),
  );
  const released = routes.routes.filter(
    (r) => !pending.has(`${r.method} ${r.path}`),
  );

  it('warns (exit 0) when only pending routes are missing', () => {
    expect(pending.size).toBeGreaterThan(0);
    const result = check(released);
    expect(result.code).toBe(0);
    expect(result.text).toMatch(/WARNING: \d+ pending route\(s\)/);
  });

  it('fails when a released route is missing', () => {
    const result = check(released.slice(1));
    expect(result.code).toBe(1);
    expect(result.text).toContain(released[0].path);
  });

  it('asks to remove pending routes once they are served', () => {
    const result = check(routes.routes);
    expect(result.code).toBe(0);
    expect(result.text).toContain('remove them from pendingRoutes');
  });
});
