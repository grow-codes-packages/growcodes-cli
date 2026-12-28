/**
 * `growcodes mcp`: stdio MCP proxy to the remote Grow MCP server.
 */
import {
  authorizedFetch,
  bridgeTransports,
  normalizeMcpUrl,
  sessionFetch,
  type MessageTransport,
} from '../mcp-proxy.js';
import { answeredFetch } from '../mcp-wait.js';
import type { CommandDef } from './types.js';

/** MCP proxy command. */
export const mcpCommands: CommandDef[] = [
  {
    path: ['mcp'],
    summary:
      'Run a local stdio MCP server that proxies to Grow (uses your login)',
    usage: 'mcp [--mcp-url <url>]',
    details:
      'Add it to any harness as a stdio server: command `growcodes`, args `["mcp"]`.\n' +
      'stdout carries MCP messages only; diagnostics go to stderr.\n' +
      'It ends when the harness closes stdin or stdout.',
    async run(ctx) {
      const url = normalizeMcpUrl(ctx.mcpUrl);
      await ctx.session.getToken();
      const [{ StdioServerTransport }, { StreamableHTTPClientTransport }] =
        await Promise.all([
          import('@modelcontextprotocol/sdk/server/stdio.js'),
          import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
        ]);
      const local = new StdioServerTransport() as unknown as MessageTransport;
      const remote: MessageTransport = new StreamableHTTPClientTransport(
        new URL(url),
        {
          fetch: answeredFetch(
            sessionFetch(authorizedFetch(ctx.session, ctx.rt.fetch), () =>
              remote.send({
                jsonrpc: '2.0',
                method: 'notifications/initialized',
              }),
            ),
          ),
        },
      ) as unknown as MessageTransport;
      await bridgeTransports(
        local,
        remote,
        (line) => ctx.rt.io.stderr.write(`${line}\n`),
        {
          input: ctx.rt.io.stdin,
          output: ctx.rt.io.stdout as Partial<NodeJS.EventEmitter>,
          onInterrupt: ctx.rt.onInterrupt?.bind(ctx.rt),
        },
      );
      // A renewed sign-in key must be saved before the process ends.
      await ctx.session.settled();
      ctx.rt.exitWithin?.(3_000);
      return 0;
    },
  },
];
