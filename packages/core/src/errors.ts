import type {
  MerchantMessage,
  UcpEndpoint,
  UcpErrorCode,
  UcpErrorShape,
  UcpToolName,
} from "./index.js";

/** Fixed Tote text per error code. Merchant wording never goes here (ADR-001 decision 8). */
const DEFAULTS: Readonly<
  Record<UcpErrorCode, { readonly message: string; readonly hint: string }>
> = {
  config: {
    message: "The UCP client configuration is invalid.",
    hint: "Fix the client configuration named in this error and restart.",
  },
  agent_profile_required: {
    message: "No agent profile URL is configured, so UCP tool calls are refused.",
    hint: "Set TOTE_AGENT_PROFILE_URL to the https URL of the Tote agent profile.",
  },
  endpoint_not_allowed: {
    message: "The endpoint policy does not allow this endpoint.",
    hint: "Use a shop returned by an earlier catalog result, or add it to the configured shops.",
  },
  tool_not_allowed: {
    message: "This UCP tool is not allowed in Tote.",
    hint: "Tote calls only catalog, cart and checkout tools, and never completes a checkout.",
  },
  invalid_input: {
    message: "The input is invalid.",
    hint: "Check the value named in this error.",
  },
  buyer_ip_required: {
    message: "Token-tier calls to a shop need the buyer's public IP address.",
    hint: "Set TOTE_BUYER_IP in .env or pass --buyer-ip with your own public IP address.",
  },
  auth_failed: {
    message: "Authentication with Shopify failed.",
    hint: "Check SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET in .env.",
  },
  rate_limited: {
    message: "Shopify rate limited the request.",
    hint: "Wait for retryAfterMs, then try again. Credentials raise the catalog limit.",
  },
  timeout: {
    message: "The request timed out.",
    hint: "Try again later. Shopify may be slow or unreachable.",
  },
  network: {
    message: "The network request failed.",
    hint: "Check the network connection and try again.",
  },
  http: {
    message: "Shopify returned an unexpected HTTP status.",
    hint: "Try again later. If it persists, report the status code.",
  },
  protocol: {
    message: "The response is not valid JSON-RPC 2.0.",
    hint: "Try again later. If it persists, the endpoint may not be a UCP MCP endpoint.",
  },
  invalid_response: {
    message: "The response does not match the expected UCP shape.",
    hint: "Report the tool name. Core does not guess missing or unknown values.",
  },
  tool_error: {
    message: "The UCP tool returned an error.",
    hint: "Check the request. Business outcomes are returned as messages, not errors.",
  },
  not_implemented: {
    message: "This feature is not implemented yet.",
    hint: "Use the Anonymous or Token tier for now.",
  },
};

/** Options for UcpError. message and hint must be fixed Tote text, never merchant text. */
export interface UcpErrorOptions {
  readonly message?: string;
  readonly hint?: string;
  readonly retryable?: boolean;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;
  readonly endpoint?: UcpEndpoint;
  readonly tool?: UcpToolName;
  readonly merchantMessages?: readonly MerchantMessage[];
  /** False when the failure happened before any request byte was written. Default true. */
  readonly requestSent?: boolean;
  /** Shopify's error.data.code, already checked by serverCodeOf. Never server text. */
  readonly serverCode?: string;
}

/** A Shopify error code Tote may show: a plain lower-case token (T-07b item 4). */
const SERVER_CODE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The error.data.code of a JSON-RPC error body, when it is a plain lower-case token such
 * as "profile_malformed". undefined for anything else. error.data.content, error.message
 * and every other server field are never read, so no server text reaches an error.
 */
export function serverCodeOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const error: unknown = Reflect.get(body, "error");
  if (typeof error !== "object" || error === null) return undefined;
  const data: unknown = Reflect.get(error, "data");
  if (typeof data !== "object" || data === null) return undefined;
  const code: unknown = Reflect.get(data, "code");
  return typeof code === "string" && SERVER_CODE.test(code) ? code : undefined;
}

/** The only error type core throws. Every instance carries an actionable hint. */
export class UcpError extends Error implements UcpErrorShape {
  override readonly name = "UcpError";
  readonly code: UcpErrorCode;
  readonly hint: string;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;
  readonly endpoint?: UcpEndpoint;
  readonly tool?: UcpToolName;
  readonly merchantMessages?: readonly MerchantMessage[];
  /**
   * False when the failure happened before any request byte was written (DNS failure,
   * connection refused, TLS failure before send). Create tools retry only then.
   */
  readonly requestSent: boolean;
  /** Shopify's error.data.code when it is a plain token, for example "profile_malformed". */
  readonly serverCode?: string;

  constructor(code: UcpErrorCode, options: UcpErrorOptions = {}) {
    super(options.message ?? DEFAULTS[code].message);
    this.code = code;
    this.hint = options.hint ?? DEFAULTS[code].hint;
    this.retryable = options.retryable ?? false;
    this.requestSent = options.requestSent ?? true;
    if (options.httpStatus !== undefined) this.httpStatus = options.httpStatus;
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
    if (options.endpoint !== undefined) this.endpoint = options.endpoint;
    if (options.tool !== undefined) this.tool = options.tool;
    if (options.merchantMessages !== undefined) this.merchantMessages = options.merchantMessages;
    if (options.serverCode !== undefined && SERVER_CODE.test(options.serverCode)) {
      this.serverCode = options.serverCode;
    }
  }

  /** A copy of this error with the endpoint and tool of the failed call attached. */
  withContext(endpoint: UcpEndpoint, tool: UcpToolName): UcpError {
    return new UcpError(this.code, {
      message: this.message,
      hint: this.hint,
      retryable: this.retryable,
      requestSent: this.requestSent,
      endpoint,
      tool,
      ...(this.httpStatus !== undefined ? { httpStatus: this.httpStatus } : {}),
      ...(this.retryAfterMs !== undefined ? { retryAfterMs: this.retryAfterMs } : {}),
      ...(this.merchantMessages !== undefined ? { merchantMessages: this.merchantMessages } : {}),
      ...(this.serverCode !== undefined ? { serverCode: this.serverCode } : {}),
    });
  }
}
