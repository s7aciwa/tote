/** Codes of IndexError. Each one names what to fix. */
export type IndexErrorCode =
  /** A data file (catalog, task, plan) is missing or malformed. */
  | "invalid_data"
  /** The run config is missing, malformed or inconsistent. */
  | "invalid_config"
  /**
   * A non-scripted model is configured while the budget cap is 0, it has no price entry, or
   * an adapter that is not the offline reference script was given for a scripted model or
   * under a 0 cap.
   */
  | "budget_required"
  /** A live model adapter was requested for a provider the Index does not wire (only openrouter). */
  | "live_runs_disabled"
  /** The config names a provider model and the command line has no --allow-spend. */
  | "spend_not_allowed"
  /** Output about to be written contains a continue_url; nothing was written. */
  | "unsafe_output";

/** A typed Index error. message says what is wrong and what to do. */
export class IndexError extends Error {
  readonly code: IndexErrorCode;

  constructor(code: IndexErrorCode, message: string) {
    super(message);
    this.name = "IndexError";
    this.code = code;
  }
}
