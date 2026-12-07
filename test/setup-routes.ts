/**
 * Route contract guard (vitest setup file): after each test file, every
 * Platform API call the CLI made through the fake runtime must match a route
 * in `contract/platform-routes.json`. That file is checked against the
 * published Platform OpenAPI document by `scripts/check-openapi.mjs`, so a
 * new CLI call cannot ship without a route the Platform actually serves.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, expect } from 'vitest';
import { platformApiCalls, routeGuard } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Parsed `contract/platform-routes.json`. */
interface RouteContract {
  basePath: string;
  routes: Array<{ method: string; path: string }>;
}

const contract = JSON.parse(
  fs.readFileSync(
    path.join(here, '..', 'contract', 'platform-routes.json'),
    'utf8',
  ),
) as RouteContract;

/**
 * Turns an OpenAPI path template into a pathname matcher.
 *
 * @param template - Path such as `/projects/{projectId}/status`.
 */
export function routePattern(template: string): RegExp {
  const body = (contract.basePath + template)
    .split(/(\{[^}]+\})/)
    .map((part) =>
      /^\{[^}]+\}$/.test(part)
        ? '[^/]+'
        : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    )
    .join('');
  return new RegExp(`^${body}/?$`);
}

const matchers = contract.routes.map((route) => ({
  method: route.method,
  pattern: routePattern(route.path),
}));

/**
 * Whether a call matches a contract route (OAuth endpoints are exempt).
 *
 * @param method - HTTP method.
 * @param pathname - Request pathname.
 */
export function inContract(method: string, pathname: string): boolean {
  if (pathname.startsWith(`${contract.basePath}/oauth/`)) return true;
  return matchers.some((m) => m.method === method && m.pattern.test(pathname));
}

afterAll(() => {
  if (!routeGuard.enabled) return;
  const unknown = [
    ...new Set(
      platformApiCalls
        .filter((call) => !inContract(call.method, call.pathname))
        .map((call) => `${call.method} ${call.pathname}`),
    ),
  ];
  expect(
    unknown,
    'Platform API calls missing from contract/platform-routes.json',
  ).toEqual([]);
});
