import { UcpError } from "./errors.js";
import {
  nodePinnedPoster,
  postPinned,
  systemResolver,
  type PinnedPoster,
  type Resolver,
} from "./https.js";
import type {
  FixtureTransport,
  HttpTransport,
  UcpEndpoint,
  UcpRequest,
  UcpResponse,
  UcpToolName,
} from "./index.js";
import { isRecord } from "./json.js";
import { parseShopDomain } from "./parsers.js";

/** The fixed Global Catalog host (ADR-001 decision 9). */
export const GLOBAL_CATALOG_HOST = "catalog.shopify.com";
/** Path of every UCP MCP endpoint. */
export const UCP_MCP_PATH = "/api/ucp/mcp";
/** Largest response body core reads. */
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

/** The UCP tools core may call. complete_checkout and get_order are absent by design. */
export const ALLOWED_TOOLS: ReadonlySet<string> = new Set<UcpToolName>([
  "search_catalog",
  "lookup_catalog",
  "get_product",
  "create_cart",
  "get_cart",
  "update_cart",
  "cancel_cart",
  "create_checkout",
  "get_checkout",
  "update_checkout",
  "cancel_checkout",
]);

/** Refuses any tool name outside the allowlist with "tool_not_allowed". */
export function assertToolAllowed(tool: unknown): asserts tool is UcpToolName {
  if (typeof tool !== "string" || !ALLOWED_TOOLS.has(tool)) {
    throw new UcpError("tool_not_allowed");
  }
}

/** The hostname of an endpoint. Shops are re-parsed, since configs may come from untyped input. */
export function endpointHost(endpoint: UcpEndpoint): string {
  return endpoint.kind === "global-catalog" ? GLOBAL_CATALOG_HOST : parseShopDomain(endpoint.shop);
}

/** Test seams for the HTTP transport. Production code passes nothing. */
export interface HttpTransportOptions {
  readonly resolver?: Resolver;
  readonly poster?: PinnedPoster;
}

/**
 * Creates the real network transport: JSON-RPC 2.0 tools/call over HTTPS POST, one DNS
 * resolution per attempt with non-public answers refused, the connection pinned to the
 * accepted address with the original Host and TLS server name, redirects refused.
 */
export function createHttpTransport(options: HttpTransportOptions = {}): HttpTransport {
  const resolver = options.resolver ?? systemResolver;
  const poster = options.poster ?? nodePinnedPoster;
  let nextId = 1;
  return {
    kind: "http",
    async send(request: UcpRequest, signal: AbortSignal): Promise<UcpResponse> {
      assertToolAllowed(request.tool);
      const hostname = endpointHost(request.endpoint);
      const id = nextId++;
      const body = JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: request.tool, arguments: request.arguments },
      });
      const raw = await postPinned(
        {
          hostname,
          path: UCP_MCP_PATH,
          headers: {
            ...request.headers,
            "content-type": "application/json",
            accept: "application/json",
          },
          body,
          signal,
          maxResponseBytes: MAX_RESPONSE_BYTES,
        },
        resolver,
        poster,
      );
      if (raw.status >= 300 && raw.status < 400) {
        throw new UcpError("http", {
          message: "The endpoint answered with a redirect, which Tote refuses.",
          httpStatus: raw.status,
        });
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.text);
      } catch {
        parsed = undefined;
      }
      if (
        isRecord(parsed) &&
        parsed["id"] !== undefined &&
        parsed["id"] !== null &&
        parsed["id"] !== id
      ) {
        throw new UcpError("protocol", { message: "The JSON-RPC response id does not match." });
      }
      return { status: raw.status, headers: raw.headers, body: parsed };
    },
  };
}

/** Answers one request in a fixture transport. */
export type FixtureHandler = (
  request: UcpRequest,
  signal: AbortSignal,
) => UcpResponse | Promise<UcpResponse>;

/**
 * Creates an offline transport that answers every request from the handler, for example
 * from recorded fixture files. It performs no network I/O itself.
 */
export function createFixtureTransport(handler: FixtureHandler): FixtureTransport {
  return {
    kind: "fixture",
    async send(request: UcpRequest, signal: AbortSignal): Promise<UcpResponse> {
      assertToolAllowed(request.tool);
      return handler(request, signal);
    },
  };
}
