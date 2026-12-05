/** Typed errors of @tote/mcp. Messages and hints are fixed Tote text. */

/** Why the server did not start. */
export type McpServerErrorCode =
  "host_not_loopback" | "invalid_port" | "invalid_options" | "listen_failed";

const TEXT: Readonly<Record<McpServerErrorCode, { message: string; hint: string }>> = {
  host_not_loopback: {
    message: "The MCP HTTP transport binds only to 127.0.0.1 or ::1.",
    hint: "Use --host 127.0.0.1 or --host ::1. Another address needs a new ADR (ADR-001, @tote/mcp).",
  },
  invalid_port: {
    message: "The port must be a whole number from 0 to 65535.",
    hint: "Pass --port with a free port, for example --port 8765.",
  },
  invalid_options: {
    message:
      "The MCP server options are invalid: overridePolicy must be deny and buyerIp configured or none.",
    hint: "Build the options as the McpServerOptions type requires (ADR-001 decisions 3 and 6).",
  },
  listen_failed: {
    message: "The MCP HTTP server could not listen on the given address and port.",
    hint: "Check that the port is free, or choose another one with --port.",
  },
};

/** Thrown by startMcpServer before the server accepts any request. */
export class McpServerError extends Error {
  readonly code: McpServerErrorCode;
  readonly hint: string;

  constructor(code: McpServerErrorCode) {
    super(TEXT[code].message);
    this.name = "McpServerError";
    this.code = code;
    this.hint = TEXT[code].hint;
  }
}
