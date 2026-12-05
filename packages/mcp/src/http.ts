/**
 * Streamable HTTP for the MCP server, on loopback only (ADR-001 decision 1, @tote/mcp
 * appendix). The server can create carts for whoever reaches it, so:
 * - it binds only to 127.0.0.1 or ::1, checked at runtime as well as by type;
 * - it answers only requests whose Host header names that loopback port, and whose Origin,
 *   when present, is a loopback origin on that port. The MCP transport spec requires the
 *   Origin check against DNS rebinding:
 *   https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#security-warning
 * - it never reads the peer address; the buyer comes only from configuration (decision 3).
 * Every MCP session (Mcp-Session-Id) gets its own Tote session state.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Logger } from "@tote/core";
import { McpServerError } from "./errors.js";
import { createSessionServer, type SessionDeps } from "./server.js";

/** The only path that serves MCP. */
export const MCP_PATH = "/mcp";

/** Largest request body accepted, in bytes. Tool inputs are a few hundred bytes. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Most MCP sessions open at once. A new session past this gets HTTP 503. */
export const MAX_SESSIONS = 16;

/** host when it is 127.0.0.1 or ::1, else undefined. */
export function loopbackHost(host: string): "127.0.0.1" | "::1" | undefined {
  return host === "127.0.0.1" || host === "::1" ? host : undefined;
}

/** Host header values that name this server: loopback names with the listening port. */
function allowedAuthorities(port: number): ReadonlySet<string> {
  const p = String(port);
  return new Set([`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`]);
}

/**
 * Whether a request may reach the MCP handler: its Host header is a loopback name with the
 * listening port, and its Origin, if any, is http:// plus one of those. Header values are
 * compared exactly, after lower-casing.
 */
export function requestAllowed(
  headers: { readonly host?: string | undefined; readonly origin?: string | undefined },
  port: number,
): boolean {
  const allowed = allowedAuthorities(port);
  const host = headers.host?.toLowerCase();
  if (host === undefined || !allowed.has(host)) return false;
  if (headers.origin === undefined) return true;
  const origin = headers.origin.toLowerCase();
  return origin.startsWith("http://") && allowed.has(origin.slice("http://".length));
}

/** A JSON-RPC error response with no id, as the SDK sends for transport-level refusals. */
function refuse(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

/** Reads the body up to MAX_BODY_BYTES. undefined when it is larger. */
async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  const declared = Number(req.headers["content-length"] ?? "0");
  if (declared > MAX_BODY_BYTES) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/** The single Mcp-Session-Id header value, if any. */
function sessionIdOf(req: IncomingMessage): string | undefined {
  const value = req.headers["mcp-session-id"];
  return typeof value === "string" ? value : undefined;
}

/** A listening loopback MCP server. */
export interface LoopbackHttpServer {
  /** The node:http server, listening. */
  readonly server: Server;
  /** The port it listens on (the one asked for, or the one the OS chose for 0). */
  readonly port: number;
  close(): Promise<void>;
}

/**
 * Starts the loopback HTTP server. Throws McpServerError "host_not_loopback" for any host
 * but 127.0.0.1 or ::1, "invalid_port" for a port outside 0 to 65535 (0 lets the OS choose)
 * and "listen_failed" when the port cannot be bound.
 */
export async function startLoopbackHttp(
  deps: SessionDeps,
  host: string,
  port: number,
  logger?: Logger,
): Promise<LoopbackHttpServer> {
  const bindHost = loopbackHost(host);
  if (bindHost === undefined) throw new McpServerError("host_not_loopback");
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new McpServerError("invalid_port");
  }
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  let listeningPort = port;

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (!requestAllowed(req.headers, listeningPort)) {
      refuse(res, 403, "Forbidden: this server answers loopback requests only.");
      return;
    }
    if (path !== MCP_PATH) {
      refuse(res, 404, `Not found: the MCP endpoint is ${MCP_PATH}.`);
      return;
    }
    let parsed: unknown;
    if (req.method === "POST") {
      const body = await readBody(req);
      if (body === undefined) {
        refuse(res, 413, "Request body too large.");
        return;
      }
      try {
        parsed = JSON.parse(body.toString("utf8"));
      } catch {
        refuse(res, 400, "Parse error: the body is not JSON.");
        return;
      }
    }
    const sessionId = sessionIdOf(req);
    if (sessionId !== undefined) {
      const transport = sessions.get(sessionId);
      if (transport === undefined) {
        refuse(res, 404, "Session not found.");
        return;
      }
      await transport.handleRequest(req, res, parsed);
      return;
    }
    if (req.method !== "POST") {
      refuse(res, 400, "Bad request: no Mcp-Session-Id.");
      return;
    }
    if (sessions.size >= MAX_SESSIONS) {
      refuse(res, 503, "Too many open MCP sessions.");
      return;
    }
    // A new transport for a request without a session. The SDK accepts only an initialize
    // request here; for anything else it answers 400 and the transport is dropped.
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, transport);
      },
    });
    transport.onclose = () => {
      if (transport.sessionId !== undefined) sessions.delete(transport.sessionId);
    };
    const session = createSessionServer(deps);
    await session.connect(transport);
    await transport.handleRequest(req, res, parsed);
    if (transport.sessionId === undefined) await session.close();
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      refuse(res, 500, "Internal error.");
    });
  });
  await new Promise<void>((resolve, reject) => {
    const failed = (): void => {
      reject(new McpServerError("listen_failed"));
    };
    server.once("error", failed);
    server.listen({ host: bindHost, port, exclusive: true }, () => {
      server.off("error", failed);
      resolve();
    });
  });
  const address = server.address();
  if (address !== null && typeof address === "object") listeningPort = address.port;
  logger?.info("mcp http listening", { host: bindHost, port: listeningPort, path: MCP_PATH });

  return {
    server,
    port: listeningPort,
    async close() {
      const open = [...sessions.values()];
      sessions.clear();
      await Promise.all(open.map((transport) => transport.close()));
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
