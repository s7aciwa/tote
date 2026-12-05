import type { Logger, UcpError } from "@tote/core";

/** Where the bot writes log lines. Chat replies go through the Bot API, not here. */
export interface Writer {
  write(text: string): unknown;
}

/** Logger that writes core's already scrubbed log lines. Debug is dropped. */
export function logLogger(log: Writer): Logger {
  const line =
    (level: string) =>
    (message: string, fields?: Readonly<Record<string, unknown>>): void => {
      const extra =
        fields !== undefined && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : "";
      log.write(`tote-bot: ${level}: ${message}${extra}\n`);
    };
  return { debug: () => undefined, info: line("info"), warn: line("warn"), error: line("error") };
}

/**
 * A core error's fixed Tote message and hint, plus the wait time for a rate limit and
 * Shopify's error code when core kept one. Core's message, hint and serverCode never
 * contain merchant text or secrets.
 */
export function errorDetail(error: UcpError): string {
  const wait =
    error.code === "rate_limited" && error.retryAfterMs !== undefined
      ? ` Retry after ${String(Math.ceil(error.retryAfterMs / 1000))} s.`
      : "";
  const code = error.serverCode === undefined ? "" : ` Shopify error code: ${error.serverCode}.`;
  return `${error.message}${wait} Hint: ${error.hint}${code}`;
}
