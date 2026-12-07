/**
 * `growcodes mcp`: stdio MCP proxy to the remote Grow MCP server.
 */
import {
  authorizedFetch,
  bridgeTransports,
  normalizeMcpUrl,
  type MessageTransport,
} from '../mcp-proxy.js';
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
      'stdout carries MCP messages only; diagnostics go to stderr.',
    async run(ctx) {
      const url = normalizeMcpUrl(ctx.mcpUrl);
      await ctx.session.getToken();
      const [{ StdioServerTransport }, { StreamableHTTPClientTransport }] =
        await Promise.all([
          import('@modelcontextprotocol/sdk/server/stdio.js'),
          import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
        ]);
      const local = new StdioServerTransport() as unknown as MessageTransport;
      const remote = new StreamableHTTPClientTransport(new URL(url), {
        fetch: authorizedFetch(ctx.session, ctx.rt.fetch),
      }) as unknown as MessageTransport;
      await bridgeTransports(local, remote, (line) =>
        ctx.rt.io.stderr.write(`${line}\n`),
      );
      return 0;
    },
  },
];
