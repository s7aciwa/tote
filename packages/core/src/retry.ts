import type { UcpError } from "./errors.js";
import type { RetryPolicy, TimeoutPolicy, UcpToolName } from "./index.js";

/** ADR-001 decision 4 defaults. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 4,
  baseDelayMs: 250,
  maxDelayMs: 8000,
  maxRetryAfterMs: 30000,
};

/** ADR-001 decision 4 defaults: 15 s per attempt, 60 s per logical call. */
export const DEFAULT_TIMEOUT_POLICY: TimeoutPolicy = { attemptMs: 15000, totalMs: 60000 };

/** Timeout for the token endpoint. */
export const TOKEN_ENDPOINT_TIMEOUT_MS = 10000;

/**
 * Full-jitter backoff: random(0, min(maxDelayMs, baseDelayMs * 2^retryIndex)).
 * retryIndex is 0 before the first retry.
 */
export function backoffDelayMs(
  policy: RetryPolicy,
  retryIndex: number,
  random: () => number,
): number {
  const cap = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** retryIndex);
  return Math.floor(random() * cap);
}

/**
 * Parses Retry-After as delay seconds or an HTTP date. Returns milliseconds, never negative,
 * or undefined when absent or unreadable.
 */
export function parseRetryAfterMs(value: string | undefined, nowMs: number): number | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (/^[0-9]+$/.test(trimmed)) return Number(trimmed) * 1000;
  if (!/[a-z]/i.test(trimmed)) return undefined;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - nowMs);
}

/** Retry groups of ADR-001 decision 4. */
export type ToolGroup = "read" | "replace" | "cancel" | "create";

/** The retry group of a tool. */
export function toolGroup(tool: UcpToolName): ToolGroup {
  switch (tool) {
    case "create_cart":
    case "create_checkout":
      return "create";
    case "update_cart":
    case "update_checkout":
      return "replace";
    case "cancel_cart":
    case "cancel_checkout":
      return "cancel";
    case "search_catalog":
    case "lookup_catalog":
    case "get_product":
    case "get_cart":
    case "get_checkout":
      return "read";
  }
}

/**
 * The retry table of ADR-001 decision 4. Reads, full replaces and cancels retry on 429,
 * 408, 5xx, timeout and network errors. Creates retry only on 429 and on failures before
 * any request byte was written. Nothing retries on a JSON-RPC result, 400, 401, 403, 404
 * or 422 (401 is handled by one token refresh, outside this table).
 */
export function isRetryable(error: UcpError, group: ToolGroup): boolean {
  if (error.code === "rate_limited") return true;
  if (group === "create") return error.code === "network" && !error.requestSent;
  if (error.code === "timeout" || error.code === "network") return true;
  if (error.code === "http" && error.httpStatus !== undefined) {
    return error.httpStatus === 408 || error.httpStatus >= 500;
  }
  return false;
}
