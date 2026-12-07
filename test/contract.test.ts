/**
 * Offline contract tests: the CLI's wire types against the vendored harness
 * contract (`contract/harness.ts`), the route list against the CLI sources,
 * and the standalone-package rule. The live check against the published
 * Platform OpenAPI document is `scripts/check-openapi.mjs` (CI job
 * `contract`), because it needs the network.
 */
import fs from 'node:fs';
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
) as { basePath: string; routes: Array<{ method: string; path: string }> };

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
  });

  it('lists the 43 public MCP tools, including grow_prepare_harness', () => {
    expect(contract.HARNESS_MCP_TOOL_NAMES).toHaveLength(43);
    expect(new Set(contract.HARNESS_MCP_TOOL_NAMES).size).toBe(43);
    expect(contract.HARNESS_MCP_TOOL_NAMES).toContain('grow_prepare_harness');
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
