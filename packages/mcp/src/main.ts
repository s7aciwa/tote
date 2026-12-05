/**
 * `tote-mcp` without the process: parses flags, reads configuration, builds the UCP client,
 * the vault and the toolset, and starts the server. bin.ts passes the real process parts.
 */
import { createToteTools } from "@tote/agent";
import {
  createHandoffVault,
  createUcpClient,
  UcpError,
  type Logger,
  type NetworkClientConfig,
  type UcpClient,
} from "@tote/core";
import { parseCommand, readConfig, USAGE, type Env } from "./config.js";
import { McpServerError } from "./errors.js";
import type { McpServerHandle, StartMcpServer } from "./index.js";
import { startMcpServer } from "./start.js";

/** Where tote-mcp writes diagnostics. stdout belongs to the stdio transport. */
export interface Writer {
  write(text: string): unknown;
}

/** What tote-mcp needs from its process. */
export interface McpProcessDeps {
  /** Environment after .env is loaded. */
  readonly env: Env;
  readonly stderr: Writer;
  /** --help output. stdout for the help text only, never while serving. */
  readonly stdout: Writer;
  /** Default createUcpClient. Tests pass an offline client. */
  readonly createClient?: (config: NetworkClientConfig) => UcpClient;
  /** Default startMcpServer. */
  readonly start?: StartMcpServer;
}

/** Outcome of runMcp: an exit code, or a running server to close on a signal. */
export type McpRun =
  | { readonly kind: "exit"; readonly code: 0 | 2 | 3 }
  | { readonly kind: "serving"; readonly handle: McpServerHandle };

/** Logger that writes core's already scrubbed log lines to stderr. Debug is dropped. */
export function stderrLogger(stderr: Writer): Logger {
  const line =
    (level: string) =>
    (message: string, fields?: Readonly<Record<string, unknown>>): void => {
      const extra =
        fields !== undefined && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : "";
      stderr.write(`tote-mcp: ${level}: ${message}${extra}\n`);
    };
  return { debug: () => undefined, info: line("info"), warn: line("warn"), error: line("error") };
}

/**
 * The same client, logging the Shopify error code of every UcpError that carries one
 * (core keeps only error.data.code as a plain token, T-07b item 4), then rethrowing it
 * unchanged. Tools turn the error into fixed Tote text for the host model, so stderr is
 * where the operator sees the code. Never arguments, results or server text.
 */
export function loggingClient(ucp: UcpClient, logger: Logger): UcpClient {
  const guard =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await call(...args);
      } catch (error) {
        if (error instanceof UcpError && error.serverCode !== undefined) {
          logger.warn("shopify error", {
            code: error.code,
            ...(error.tool !== undefined ? { tool: error.tool } : {}),
            shopifyErrorCode: error.serverCode,
          });
        }
        throw error;
      }
    };
  return {
    tier: ucp.tier,
    searchCatalog: guard(ucp.searchCatalog.bind(ucp)),
    lookupCatalog: guard(ucp.lookupCatalog.bind(ucp)),
    getProduct: guard(ucp.getProduct.bind(ucp)),
    createCart: guard(ucp.createCart.bind(ucp)),
    getCart: guard(ucp.getCart.bind(ucp)),
    updateCart: guard(ucp.updateCart.bind(ucp)),
    cancelCart: guard(ucp.cancelCart.bind(ucp)),
    createCheckout: guard(ucp.createCheckout.bind(ucp)),
    getCheckout: guard(ucp.getCheckout.bind(ucp)),
    updateCheckout: guard(ucp.updateCheckout.bind(ucp)),
    cancelCheckout: guard(ucp.cancelCheckout.bind(ucp)),
  };
}

/**
 * Runs tote-mcp. Exit codes: 0 help, 2 bad flags, configuration or options, 3 the server
 * could not start (port in use) or an unexpected error.
 */
export async function runMcp(argv: readonly string[], deps: McpProcessDeps): Promise<McpRun> {
  const { stderr } = deps;
  const command = parseCommand(argv);
  if (!command.ok) {
    stderr.write(`tote-mcp: ${command.error.message} Hint: ${command.error.hint}\n\n${USAGE}`);
    return { kind: "exit", code: 2 };
  }
  if (command.value.kind === "help") {
    deps.stdout.write(USAGE);
    return { kind: "exit", code: 0 };
  }
  const config = readConfig(deps.env);
  if (!config.ok) {
    stderr.write(`tote-mcp: ${config.error.message} Hint: ${config.error.hint}\n`);
    return { kind: "exit", code: 2 };
  }
  const logger = stderrLogger(stderr);
  try {
    const client = (deps.createClient ?? createUcpClient)({
      auth: config.value.auth,
      endpointPolicy: { mode: "discovered" },
      agentProfileUrl: config.value.agentProfileUrl,
      logger,
    });
    const ucp = loggingClient(client, logger);
    const vault = createHandoffVault();
    const handle = await (deps.start ?? startMcpServer)({
      transport: command.value.kind === "stdio" ? { kind: "stdio" } : command.value,
      tools: createToteTools({ ucp, vault }),
      vault,
      buyerIp: config.value.buyerIp,
      overridePolicy: { mode: "deny" },
      logger,
    });
    return { kind: "serving", handle };
  } catch (error) {
    if (error instanceof McpServerError) {
      stderr.write(`tote-mcp: ${error.message} Hint: ${error.hint}\n`);
      return { kind: "exit", code: error.code === "listen_failed" ? 3 : 2 };
    }
    // Anything else is a bug or a core config error; only the name is shown.
    const name = error instanceof Error ? error.name : "unknown";
    stderr.write(`tote-mcp: could not start (${name}). Please report it.\n`);
    return { kind: "exit", code: 3 };
  }
}
