/**
 * `login`, `logout`, `whoami`, `use`.
 */
import { flagBool, flagList } from '../args.js';
import {
  ACCEPTED_PERSONAL_TOKEN_PREFIXES,
  CLI_DEFAULT_SCOPES,
  CLI_OAUTH_CLIENT_ID,
  ENV,
} from '../constants.js';
import { CliError, EXIT_CODES, usageError } from '../errors.js';
import { ApiClient } from '../http.js';
import {
  pollDeviceToken,
  revokeToken,
  startDeviceAuthorization,
  type OAuthDeps,
} from '../oauth.js';
import { readAllText } from '../runtime.js';
import { credentialKindOf } from '../session.js';
import { VERSION } from '../version.js';
import type { HarnessHeartbeatRequest } from '../wire-types.js';
import { requireArg } from './helpers.js';
import type { CommandContext, CommandDef } from './types.js';

/**
 * OAuth helper dependencies for the current context.
 *
 * @param ctx - Command context.
 */
function oauthDeps(ctx: CommandContext): OAuthDeps {
  return {
    fetch: ctx.rt.fetch,
    apiUrl: ctx.apiUrl,
    now: ctx.rt.now,
    sleep: ctx.rt.sleep,
    clientId: CLI_OAUTH_CLIENT_ID,
  };
}

/**
 * Sends a best-effort CLI session heartbeat for harness credentials.
 *
 * @param ctx - Command context.
 * @param projectId - Optional project the session works on.
 * @param load - Listener capacity and busy slots (`growcodes listen`).
 */
export async function sendHeartbeat(
  ctx: CommandContext,
  projectId?: string,
  load?: { capacity: number; busy: number },
  timeoutMs?: number,
): Promise<boolean> {
  const credential = await ctx.session.credential().catch(() => null);
  if (!credential || credential.kind === 'api_key') return false;
  const body: HarnessHeartbeatRequest = {
    clientKind: 'cli',
    clientName: 'growcodes',
    clientVersion: VERSION,
    transport: 'cli',
    ...(projectId ? { projectId } : {}),
    ...(load ? { capacity: load.capacity, busy: load.busy } : {}),
  };
  try {
    await ctx.api().request('POST', 'harness/sessions/heartbeat', {
      body,
      timeoutMs,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates and stores a personal token read from stdin.
 *
 * @param ctx - Command context.
 */
async function loginWithToken(ctx: CommandContext): Promise<unknown> {
  if (ctx.rt.io.stdinIsTTY) {
    throw usageError(
      'Pipe the token on stdin, e.g. `growcodes login --token-stdin < token.txt`',
    );
  }
  const token = (await readAllText(ctx.rt.io.stdin)).trim();
  if (!token) throw usageError('No token on stdin');
  if (
    /\s/.test(token) ||
    !ACCEPTED_PERSONAL_TOKEN_PREFIXES.some((prefix) => token.startsWith(prefix))
  ) {
    throw usageError(
      'Expected a personal harness token (grow_hpt_…) or a Platform API key (grow_upk_…)',
    );
  }
  const probe = new ApiClient(ctx.apiUrl, ctx.rt.fetch, {
    getToken: async () => token,
    refreshAfterUnauthorized: async () => null,
  });
  const whoami = await probe.request('GET', 'harness/whoami');
  const backend = await ctx.session.saveCredential({
    kind: credentialKindOf(token),
    accessToken: token,
  });
  return {
    loggedIn: true,
    apiUrl: ctx.apiUrl,
    credentialKind: credentialKindOf(token),
    tokenStore: backend,
    whoami,
  };
}

/**
 * Runs the device authorization grant.
 *
 * @param ctx - Command context.
 */
async function loginWithDevice(ctx: CommandContext): Promise<unknown> {
  const scopes = flagList(ctx.args.flags, 'scope');
  const device = await startDeviceAuthorization(
    oauthDeps(ctx),
    scopes.length ? scopes : CLI_DEFAULT_SCOPES,
  );
  const link = device.verificationUriComplete ?? device.verificationUri;
  ctx.rt.io.stderr.write(
    `To sign in, open ${device.verificationUri} and enter the code:\n\n    ${device.userCode}\n\n`,
  );
  const allowBrowser =
    ctx.args.flags.browser !== false &&
    !ctx.rt.env[ENV.noBrowser] &&
    ctx.rt.io.stdoutIsTTY;
  if (allowBrowser && (await ctx.rt.openUrl(link))) {
    ctx.rt.io.stderr.write('Opened your browser. Waiting for approval…\n');
  } else {
    ctx.rt.io.stderr.write('Waiting for approval…\n');
  }
  const set = await pollDeviceToken(oauthDeps(ctx), device);
  const credential = await ctx.session.saveTokenSet(set, CLI_OAUTH_CLIENT_ID);
  const backend =
    (await ctx.config.load()).credentials?.[ctx.apiUrl]?.backend ?? 'unknown';
  const whoami = await ctx
    .api()
    .request('GET', 'harness/whoami')
    .catch(() => null);
  await sendHeartbeat(ctx);
  return {
    loggedIn: true,
    apiUrl: ctx.apiUrl,
    credentialKind: credential.kind,
    scopes: credential.scopes,
    expiresAt: credential.expiresAt,
    tokenStore: backend,
    whoami,
  };
}

/** Authentication commands. */
export const authCommands: CommandDef[] = [
  {
    path: ['login'],
    summary:
      'Sign in (device code in the browser, or a personal token on stdin)',
    usage: 'login [--token-stdin] [--no-browser] [--scope <scope>]…',
    flags: {
      'token-stdin': {
        type: 'boolean',
        description: 'Read a personal harness token (grow_hpt_…) from stdin',
      },
      browser: {
        type: 'boolean',
        description: 'Open the browser automatically (--no-browser to skip)',
      },
      scope: {
        type: 'list',
        description: 'Request only these scopes (repeatable)',
      },
    },
    async run(ctx) {
      if (ctx.session.fromEnvironment) {
        throw usageError(
          `${ENV.token} is set; unset it to log in interactively`,
        );
      }
      const result = flagBool(ctx.args.flags, 'token-stdin')
        ? await loginWithToken(ctx)
        : await loginWithDevice(ctx);
      ctx.out.result(result, (value) => {
        const r = value as {
          apiUrl: string;
          tokenStore: string;
          credentialKind: string;
        };
        return `Logged in to ${r.apiUrl} (${r.credentialKind}); credential kept in ${r.tokenStore}.`;
      });
    },
  },
  {
    path: ['logout'],
    summary: 'Revoke and forget the stored credential',
    usage: 'logout [--no-revoke]',
    flags: {
      revoke: {
        type: 'boolean',
        description: 'Revoke OAuth tokens on the server (default on)',
      },
    },
    async run(ctx) {
      const credential = await ctx.session.credential();
      let revoked = false;
      if (
        credential &&
        credential.kind === 'harness_oauth' &&
        ctx.args.flags.revoke !== false &&
        !ctx.session.fromEnvironment
      ) {
        if (credential.refreshToken)
          revoked = await revokeToken(
            oauthDeps(ctx),
            credential.refreshToken,
            'refresh_token',
          );
        revoked =
          (await revokeToken(
            oauthDeps(ctx),
            credential.accessToken,
            'access_token',
          )) || revoked;
      }
      await ctx.session.clear();
      ctx.out.result(
        { loggedOut: true, apiUrl: ctx.apiUrl, revoked },
        () =>
          `Logged out of ${ctx.apiUrl}${revoked ? ' (tokens revoked)' : ''}.` +
          (credential?.kind === 'harness_personal'
            ? ' Personal tokens stay valid until you revoke them in User Panel.'
            : ''),
      );
    },
  },
  {
    path: ['whoami'],
    summary: 'Show the signed-in user, credential and harness access status',
    usage: 'whoami',
    async run(ctx) {
      const result = await ctx
        .api()
        .request<Record<string, unknown>>('GET', 'harness/whoami');
      await sendHeartbeat(ctx);
      ctx.out.result(result);
      const access = result?.access as
        { allowed?: boolean; blockedReasons?: string[] } | undefined;
      if (access && access.allowed === false) {
        ctx.out.info(
          `Harness access is blocked: ${(access.blockedReasons ?? []).join(', ')}`,
        );
        return EXIT_CODES.blocked;
      }
    },
  },
  {
    path: ['use'],
    summary: 'Set the default project for later commands',
    usage: 'use <projectId> | use --clear',
    maxArgs: 1,
    flags: {
      clear: { type: 'boolean', description: 'Forget the default project' },
    },
    async run(ctx) {
      if (flagBool(ctx.args.flags, 'clear')) {
        await ctx.config.update((config) => delete config.defaultProjectId);
        ctx.out.result(
          { defaultProjectId: null },
          () => 'Default project cleared.',
        );
        return;
      }
      const projectId = requireArg(ctx, 0, 'projectId');
      if (!/^[A-Za-z0-9-]{1,64}$/.test(projectId))
        throw usageError('Invalid project id');
      await ctx
        .api()
        .request('GET', `projects/${encodeURIComponent(projectId)}`)
        .catch((error: unknown) => {
          if (error instanceof CliError && error.status === 404) {
            throw new CliError(
              `Project ${projectId} not found or not shared with this login`,
              'project_not_found',
              EXIT_CODES.remote,
              { traceId: error.traceId },
            );
          }
          throw error;
        });
      await ctx.config.update((config) => {
        config.defaultProjectId = projectId;
      });
      ctx.out.result(
        { defaultProjectId: projectId },
        () => `Default project set to ${projectId}.`,
      );
    },
  },
];
