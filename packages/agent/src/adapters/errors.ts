/** Machine-readable codes for model adapter failures. */
export type ModelAdapterErrorCode =
  /** Missing or invalid adapter configuration, for example an unset API key variable. */
  | "config"
  /** The provider refused the API key (HTTP 401 or 403). */
  | "auth"
  /** HTTP 402: the account or key has no credits left. Not retried. */
  | "insufficient_credits"
  /** HTTP 429 after all retries, or a Retry-After longer than the policy allows. */
  | "rate_limited"
  /** The provider rejected the request (HTTP 400, 404, 413, 422). Not retried. */
  | "invalid_request"
  /** HTTP 5xx or a network failure after all retries. */
  | "provider_unavailable"
  /** Any other HTTP failure. */
  | "provider_error"
  /** Every attempt hit the per-attempt timeout. */
  | "timeout"
  /** The caller's signal aborted the step. */
  | "aborted"
  /** The response could not be read as one model turn. */
  | "invalid_response"
  /** The model hit its output token limit before a tool call or a reply. */
  | "output_truncated"
  /** The provider withheld the output for safety reasons. */
  | "content_filtered"
  /** The SDK tried a second HTTP request inside one step (ADR-001 decision 5). */
  | "unexpected_request";

/** Fixed text per code. Never provider response text, which can echo prompt data. */
const MESSAGES: Readonly<Record<ModelAdapterErrorCode, string>> = {
  config: "The model adapter configuration is invalid.",
  auth: "The provider refused the API key. Check the key in .env and the account's access to this model.",
  insufficient_credits:
    "The provider account or API key has insufficient credits. Add credits in the provider's dashboard.",
  rate_limited:
    "The provider is rate limiting requests. Wait and rerun, or lower the run concurrency.",
  invalid_request:
    "The provider rejected the request. Check the model id and the request settings for this model.",
  provider_unavailable: "The provider is unavailable or the network failed. Retry later.",
  provider_error: "The provider returned an unexpected HTTP error.",
  timeout: "The model call timed out on every attempt.",
  aborted: "The model call was aborted by the caller.",
  invalid_response: "The provider response could not be read as one model turn.",
  output_truncated:
    "The model reached its output token limit before it produced a tool call or a reply. Raise maxOutputTokens.",
  content_filtered: "The provider withheld the model output.",
  unexpected_request:
    "The provider SDK tried a second HTTP request inside one step. Tote allows exactly one request per step.",
};

/** Options for ModelAdapterError. */
export interface ModelAdapterErrorOptions {
  readonly provider: string;
  /** HTTP status of the last attempt, when there was one. */
  readonly status?: number;
  /** Number of HTTP attempts made. */
  readonly attempts?: number;
  /** Extra fixed Tote text, for example which variable to set. Never provider text. */
  readonly hint?: string;
}

/**
 * Error thrown by model adapters. The message is fixed Tote text: no provider response
 * body, no request body, no API key. There is deliberately no `cause`, because the SDK's
 * error carries the request body (catalog data) and the response body.
 */
export class ModelAdapterError extends Error {
  readonly code: ModelAdapterErrorCode;
  readonly provider: string;
  readonly status: number | undefined;
  readonly attempts: number;
  /** Whether rerunning the step later may succeed. */
  readonly retryable: boolean;

  constructor(code: ModelAdapterErrorCode, options: ModelAdapterErrorOptions) {
    const hint = options.hint === undefined ? "" : ` ${options.hint}`;
    const status = options.status === undefined ? "" : ` (HTTP ${String(options.status)})`;
    super(`${options.provider}: ${MESSAGES[code]}${status}${hint}`);
    this.name = "ModelAdapterError";
    this.code = code;
    this.provider = options.provider;
    this.status = options.status;
    this.attempts = options.attempts ?? 0;
    this.retryable =
      code === "rate_limited" || code === "provider_unavailable" || code === "timeout";
  }
}
