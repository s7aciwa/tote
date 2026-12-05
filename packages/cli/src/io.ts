import type { Logger, UcpError } from "@tote/core";

/** Where the CLI writes. stdout carries results only; everything else goes to stderr. */
export interface Writer {
  write(text: string): unknown;
}

/** Logger that writes core's already scrubbed log lines to stderr. Debug is dropped. */
export function stderrLogger(stderr: Writer): Logger {
  const line =
    (level: string) =>
    (message: string, fields?: Readonly<Record<string, unknown>>): void => {
      const extra =
        fields !== undefined && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : "";
      stderr.write(`tote: ${level}: ${message}${extra}\n`);
    };
  return { debug: () => undefined, info: line("info"), warn: line("warn"), error: line("error") };
}

/** Error codes caused by configuration or input rather than by Shopify or the network. */
export const CONFIG_CODES: ReadonlySet<string> = new Set([
  "config",
  "agent_profile_required",
  "invalid_input",
]);

/**
 * A core error's fixed Tote message and hint, plus the wait time for a rate limit and
 * Shopify's error code when core kept one, without the "tote: " prefix. Core's message,
 * hint and serverCode never contain merchant text or secrets.
 */
export function errorDetail(error: UcpError): string {
  const wait =
    error.code === "rate_limited" && error.retryAfterMs !== undefined
      ? ` Retry after ${String(Math.ceil(error.retryAfterMs / 1000))} s.`
      : "";
  // Shopify's error.data.code, which core keeps only as a plain token (T-07b item 4).
  const code = error.serverCode === undefined ? "" : ` Shopify error code: ${error.serverCode}.`;
  return `${error.message}${wait} Hint: ${error.hint}${code}`;
}

/** One stderr line for a core error (see errorDetail). */
export function describeError(error: UcpError): string {
  return `tote: ${errorDetail(error)}`;
}
