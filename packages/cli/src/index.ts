/**
 * @tote/cli: the "tote" command line (ADR-001). `tote search` (T-09a) runs one catalog
 * search; `tote ask` (T-09b) runs the agent from a request to a handoff; `tote web` (T-18)
 * serves a local page that runs the same agent.
 */
import type { RunLimits } from "@tote/agent";

/** Parsed command line. */
export interface CliOptions {
  readonly prompt: string;
  /** Model id in "provider:model" form. Default comes from TOTE_MODEL in .env. */
  readonly model?: string;
  /** Print the result as JSON on stdout instead of text. */
  readonly json: boolean;
  /**
   * Print resolved continue_url values even when stdout is not a TTY. Default false:
   * when stdout is not a TTY (pipes, agents capturing output into logs), the CLI prints
   * only HandoffRefs, in text and JSON mode alike. On a TTY the URL is shown to the buyer.
   * Logs on stderr never contain it.
   */
  readonly showHandoff: boolean;
  /** Overrides TOTE_BUYER_IP for this run. */
  readonly buyerIp?: string;
  /** Overrides TOTE_SHIPS_TO for this run. ISO 3166-1 alpha-2, any case. */
  readonly shipsTo?: string;
  readonly limits?: Partial<RunLimits>;
}

/** Parsed options of `tote web`. The request comes from the page, not the command line. */
export interface WebOptions {
  /** Port on 127.0.0.1. Default: a free port the system picks. */
  readonly port?: number;
  readonly model?: string;
  readonly buyerIp?: string;
  readonly shipsTo?: string;
  readonly limits?: Partial<RunLimits>;
}

/**
 * Process exit codes: 0 ok, 1 run finished but no candidate satisfied all constraints,
 * 2 bad flags or missing configuration, 3 UCP or model error after retries.
 */
export type ExitCode = 0 | 1 | 2 | 3;

/** CLI entry point signature. Returns the exit code. */
export type RunCli = (argv: readonly string[]) => Promise<ExitCode>;

export { createRunCli, describeError, type CliDependencies, type Writer } from "./main.js";
export {
  parseCommand,
  USAGE,
  DEFAULT_LIMIT,
  MAX_PROMPT_LENGTH,
  type Command,
  type UsageError,
} from "./args.js";
export {
  readSearchConfig,
  readAskConfig,
  CONFIG_DOCS,
  type Env,
  type SearchConfig,
  type AskConfig,
  type AskOverrides,
  type ConfigError,
} from "./config.js";
export {
  MODEL_PROVIDERS,
  selectModel,
  type ModelAdapterFactory,
  type ModelRegistry,
} from "./models.js";
export {
  runAsk,
  executeAsk,
  type AskDependencies,
  type AskOutcome,
  type AskRequest,
  type ExecuteDependencies,
  type Prompt,
} from "./ask.js";
export { runWeb, WEB_OVERRIDE_DENIED_NOTE, type WebDependencies } from "./web-command.js";
export {
  startWebServer,
  WebListenError,
  MAX_BODY_BYTES,
  MAX_KEPT_RUNS,
  type WebCart,
  type WebRun,
  type WebServer,
  type WebServerOptions,
} from "./web.js";
export {
  createBrowseCart,
  parseCartRequest,
  CartError,
  OfferRegistry,
  RateWindow,
  MAX_CART_LINES,
  MAX_LINE_QUANTITY,
  MIN_LINE_QUANTITY,
  MAX_REGISTERED_OFFERS,
  CART_RATE_MAX,
  CART_RATE_WINDOW_MS,
  type BrowseCartOptions,
  type BrowseCartRequest,
} from "./cart.js";
export {
  formatAskJson,
  formatAskText,
  askView,
  OVERRIDE_DENIED_NOTE,
  constraintLabel,
  plainText,
  NOTE_TEXT,
  HANDOFF_ACTION,
  type AskReport,
  type HandoffInfo,
  type HandoffKind,
  type OfferInfo,
} from "./ask-output.js";
export {
  offerRows,
  formatTable,
  formatJson,
  formatColumns,
  displayText,
  clip,
  TITLE_WIDTH,
  type OfferRow,
} from "./output.js";
