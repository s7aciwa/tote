/**
 * @tote/mcp: MCP server that exposes the Tote toolset (search, get_product, compare,
 * build_cart, start_checkout) to MCP hosts (ADR-001).
 */
import type { BuyerIpSource, Logger } from "@tote/core";
import type { HandoffVault, ToteToolset } from "@tote/agent";

/** How the server talks to its host. */
export type McpServerTransport =
  | { readonly kind: "stdio" }
  /**
   * Streamable HTTP. Loopback only; binding to any other address needs a new ADR
   * because the server can create carts for whoever reaches it.
   */
  | { readonly kind: "http"; readonly host: "127.0.0.1" | "::1"; readonly port: number };

/** Options for starting the MCP server. */
export interface McpServerOptions {
  readonly transport: McpServerTransport;
  readonly tools: ToteToolset;
  readonly vault: HandoffVault;
  /** "configured" (TOTE_BUYER_IP) or "none". Never the loopback peer address. */
  readonly buyerIp: BuyerIpSource;
  /**
   * The MCP server always runs tools with OverridePolicy "deny": the host model cannot
   * approve a constraint gap on the buyer's behalf. ADR-001 decision 6.
   */
  readonly overridePolicy: { readonly mode: "deny" };
  readonly logger?: Logger;
}

/** A running server. */
export interface McpServerHandle {
  close(): Promise<void>;
}

/** Entry point signature. */
export type StartMcpServer = (options: McpServerOptions) => Promise<McpServerHandle>;

// Runtime entry points (T-07).
export { McpServerError, type McpServerErrorCode } from "./errors.js";
export { startMcpServer } from "./start.js";
