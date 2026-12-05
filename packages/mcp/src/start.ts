/**
 * startMcpServer: validates the options at runtime (the same rules the McpServerOptions
 * type states), then serves the Tote toolset over stdio or loopback Streamable HTTP.
 */
import type { Readable, Writable } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { McpServerError } from "./errors.js";
import { startHandoffPage } from "./handoff.js";
import { startLoopbackHttp } from "./http.js";
import type { McpServerHandle, McpServerOptions, StartMcpServer } from "./index.js";
import { createSessionServer, type SessionDeps } from "./server.js";

/**
 * Throws "invalid_options" unless overridePolicy is "deny" and buyerIp is "configured" or
 * "none". Callers that bypass the type (plain JavaScript, a cast) get the same rules.
 */
function checkOptions(options: McpServerOptions): void {
  const mode: unknown = options.overridePolicy.mode;
  const source: unknown = options.buyerIp.kind;
  if (mode !== "deny" || (source !== "configured" && source !== "none")) {
    throw new McpServerError("invalid_options");
  }
}

/**
 * Serves one MCP session over the given streams with newline-delimited JSON-RPC, as the
 * SDK's stdio transport does. startMcpServer passes process.stdin and process.stdout;
 * tests pass in-memory streams.
 */
export async function startStdio(
  deps: SessionDeps,
  input: Readable,
  output: Writable,
): Promise<McpServerHandle> {
  const server = createSessionServer(deps);
  await server.connect(new StdioServerTransport(input, output));
  deps.logger?.info("mcp stdio ready", {});
  return {
    close: () => server.close(),
  };
}

/**
 * Starts the MCP server. Throws McpServerError before serving on invalid options. In both
 * modes the loopback handoff page listens on 127.0.0.1 on a free port (T-07b item 2b), and
 * close() stops it with the server.
 */
export const startMcpServer: StartMcpServer = async (options) => {
  checkOptions(options);
  const transport = options.transport;
  const kind: unknown = transport.kind;
  if (kind !== "stdio" && kind !== "http") throw new McpServerError("invalid_options");
  const handoffPage = await startHandoffPage({ vault: options.vault });
  const deps: SessionDeps = {
    tools: options.tools,
    vault: options.vault,
    buyerIp: options.buyerIp,
    handoffPage,
    ...(options.logger !== undefined ? { logger: options.logger } : {}),
  };
  try {
    const served =
      transport.kind === "stdio"
        ? await startStdio(deps, process.stdin, process.stdout)
        : await startLoopbackHttp(deps, transport.host, transport.port, options.logger);
    return {
      close: async () => {
        await served.close();
        await handoffPage.close();
      },
    };
  } catch (error) {
    await handoffPage.close();
    throw error;
  }
};
