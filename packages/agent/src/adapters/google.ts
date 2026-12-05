// Google Gemini API adapter (generateContent).
//
// Request shape (docs/index/methodology.md section 7, "Request Shapes"):
// generationConfig.thinkingConfig.thinkingLevel "medium" for gemini-3.8-flash and
// gemini-3.5-flash-lite. No temperature or top_p: later Gemini models return HTTP 400 when
// they are sent, https://aistudio.google.com/docs/whats-new-gemini-3.6 (fetched 2026-11-12).
//
// trainingOptOut "sent" applies by API terms on Paid Services only: "Google doesn't use
// your prompts ... or responses to improve our products" (Paid Services), while on Unpaid
// Services "Google uses the content you submit to the Services and any generated responses
// to provide, improve" its products. Access "is a "Paid Service" only when accessing the API
// through a Cloud Project associated with an active billing account",
// https://aistudio.google.com/docs/terms (effective 2026-03-23, fetched 2026-11-12); the
// pricing page marks the paid tier "Content not used to improve our products",
// https://aistudio.google.com/docs/pricing. There is no per-request field. The adapter
// cannot see the billing state of a key, so the operator must state it with
// tier: "paid"; without that statement the adapter is not built.
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { Secret } from "@tote/core";
import { ModelAdapterError } from "./errors.js";
import { createRequestGuard, createSdkAdapter } from "./sdk-adapter.js";
import type { CommonAdapterConfig, ProviderModelAdapter } from "./types.js";

/** Pinned base URL of the Gemini API. */
export const GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

/** Values of thinkingConfig.thinkingLevel. */
export type GoogleThinkingLevel = "minimal" | "low" | "medium" | "high";

/** Configuration for createGoogleAdapter. */
export interface GoogleAdapterConfig extends CommonAdapterConfig {
  /** GOOGLE_API_KEY through readProviderKey. */
  readonly apiKey: Secret;
  /**
   * The operator's statement that the key belongs to a Cloud project with an active billing
   * account (Gemini API Paid Services). Free-tier content is used to improve Google's
   * products, so a free-tier key must never be used with Tote (API Terms section 2.3.24).
   */
  readonly tier: "paid";
  /** Index v0: "medium" for gemini-3.8-flash and gemini-3.5-flash-lite. */
  readonly thinkingLevel: GoogleThinkingLevel;
}

const LEVELS: ReadonlySet<string> = new Set(["minimal", "low", "medium", "high"]);

/** Creates an adapter for one Gemini model. One request per step, no SDK loop. */
export function createGoogleAdapter(config: GoogleAdapterConfig): ProviderModelAdapter {
  // Checked at runtime too, for configs built from untyped input.
  const tier: unknown = config.tier;
  if (tier !== "paid") {
    throw new ModelAdapterError("config", {
      provider: "google",
      hint: 'Set tier: "paid" only for a key on a Cloud project with active billing. Free-tier content is used to improve Google products, so Tote cannot use it.',
    });
  }
  if (!LEVELS.has(config.thinkingLevel)) {
    throw new ModelAdapterError("config", {
      provider: "google",
      hint: "thinkingLevel must be minimal, low, medium or high.",
    });
  }
  const guard = createRequestGuard(config.fetch);
  const provider = createGoogleGenerativeAI({
    apiKey: config.apiKey.reveal(),
    baseURL: GOOGLE_BASE_URL,
    fetch: guard.fetch,
  });
  return createSdkAdapter({
    provider: "google",
    config,
    cost: { kind: "priced", pricing: config.pricing },
    model: provider.languageModel(config.model),
    guard,
    callOptions: {
      providerOptions: { google: { thinkingConfig: { thinkingLevel: config.thinkingLevel } } },
    },
  });
}
