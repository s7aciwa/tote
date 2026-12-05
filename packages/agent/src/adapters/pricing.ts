import { ModelAdapterError } from "./errors.js";

/** A higher rate that applies when one request's input tokens exceed a threshold. */
export interface LongPromptRate {
  /** The higher rate applies when input tokens are strictly above this number. */
  readonly aboveInputTokens: number;
  readonly inputUsdPerMTok: number;
  readonly outputUsdPerMTok: number;
}

/**
 * Published per-token prices for one model, in USD per million tokens. Output prices
 * include thinking or reasoning tokens for every model in the Index v0 matrix
 * (docs/index/methodology.md section 7).
 */
export interface ModelPricing {
  readonly inputUsdPerMTok: number;
  readonly outputUsdPerMTok: number;
  readonly longPrompt?: LongPromptRate;
  /** Last day (UTC, YYYY-MM-DD) the rate is valid. After it, cost is not computed. */
  readonly validThrough?: string;
  /** Where the rate comes from and when it was read, for Index records. */
  readonly source: string;
}

/**
 * Cost of one step, or why it is missing. "computed" comes from a published rate card;
 * "reported" is the amount the provider says it charged (OpenRouter usage.cost, in the
 * provider's credits); "not_reported" means the provider response carried no cost.
 */
export type StepCost =
  | { readonly status: "computed"; readonly usd: number; readonly source: string }
  | { readonly status: "rate_expired"; readonly source: string }
  | { readonly status: "reported"; readonly credits: number; readonly source: string }
  | { readonly status: "not_reported"; readonly source: string };

/** Checks a pricing entry. Throws ModelAdapterError "config" with the reason. */
export function validatePricing(provider: string, pricing: ModelPricing): void {
  const rates = [pricing.inputUsdPerMTok, pricing.outputUsdPerMTok];
  if (pricing.longPrompt !== undefined) {
    rates.push(pricing.longPrompt.inputUsdPerMTok, pricing.longPrompt.outputUsdPerMTok);
    if (!Number.isInteger(pricing.longPrompt.aboveInputTokens)) {
      throw new ModelAdapterError("config", {
        provider,
        hint: "pricing.longPrompt.aboveInputTokens must be an integer.",
      });
    }
  }
  if (!rates.every((rate) => Number.isFinite(rate) && rate >= 0)) {
    throw new ModelAdapterError("config", {
      provider,
      hint: "Pricing rates must be finite numbers >= 0 (USD per million tokens).",
    });
  }
  if (pricing.validThrough !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(pricing.validThrough)) {
    throw new ModelAdapterError("config", {
      provider,
      hint: "pricing.validThrough must be a YYYY-MM-DD date.",
    });
  }
}

/** Cost of one step from its token counts. nowMs decides whether the rate is still valid. */
export function stepCost(
  pricing: ModelPricing,
  inputTokens: number,
  outputTokens: number,
  nowMs: number,
): StepCost {
  if (
    pricing.validThrough !== undefined &&
    new Date(nowMs).toISOString().slice(0, 10) > pricing.validThrough
  ) {
    return { status: "rate_expired", source: pricing.source };
  }
  const long = pricing.longPrompt;
  const rate = long !== undefined && inputTokens > long.aboveInputTokens ? long : pricing;
  const usd = (inputTokens * rate.inputUsdPerMTok + outputTokens * rate.outputUsdPerMTok) / 1e6;
  // Round to a nano-dollar so float noise does not reach Index tables.
  return { status: "computed", usd: Math.round(usd * 1e9) / 1e9, source: pricing.source };
}
