// Index v0 model matrix (docs/index/methodology.md section 7, "Target Model Matrix", and
// section 9). Effort settings and prices as published there on 2026-11-12. Presets are
// configuration data: callers pass them to the factories and can override any field.
import type { AnthropicEffort } from "./anthropic.js";
import type { GoogleThinkingLevel } from "./google.js";
import type { OpenAIReasoningEffort } from "./openai.js";
import type { ModelPricing } from "./pricing.js";

const ANTHROPIC_PRICING = "https://claude.com/pricing (2026-11-12)";
const GOOGLE_PRICING = "https://aistudio.google.com/docs/pricing (2026-11-12)";

/** Request settings and price of one model, per provider. */
export type ModelPreset =
  | {
      readonly provider: "anthropic";
      readonly effort: AnthropicEffort;
      readonly pricing: ModelPricing;
    }
  | {
      readonly provider: "openai";
      readonly reasoningEffort: OpenAIReasoningEffort;
      readonly pricing: ModelPricing;
    }
  | {
      readonly provider: "google";
      readonly thinkingLevel: GoogleThinkingLevel;
      readonly pricing: ModelPricing;
    };

/** One preset per Index v0 model, keyed by provider model id. */
export const INDEX_V0_PRESETS = {
  "claude-sonnet-5-5": {
    provider: "anthropic",
    effort: "high",
    pricing: { inputUsdPerMTok: 2, outputUsdPerMTok: 10, source: ANTHROPIC_PRICING },
  },
  "claude-haiku-5-5": {
    provider: "anthropic",
    effort: "medium",
    pricing: {
      inputUsdPerMTok: 0.1,
      outputUsdPerMTok: 0.5,
      // $0.50 / $2.50 for prompts above 100,000 tokens (internal R-05 critic review, re-review 3).
      longPrompt: { aboveInputTokens: 100000, inputUsdPerMTok: 0.5, outputUsdPerMTok: 2.5 },
      source: ANTHROPIC_PRICING,
    },
  },
  "gpt-6.1-sol": {
    provider: "openai",
    reasoningEffort: "medium",
    pricing: {
      inputUsdPerMTok: 2,
      outputUsdPerMTok: 10,
      source: "https://developers.openai.com/api/docs/models/gpt-6.1-sol (2026-11-12)",
    },
  },
  "gpt-6-luna": {
    provider: "openai",
    reasoningEffort: "none",
    pricing: {
      inputUsdPerMTok: 0.1,
      outputUsdPerMTok: 0.5,
      source: "https://developers.openai.com/api/docs/models/gpt-6-luna (2026-11-12)",
    },
  },
  "gemini-3.8-flash": {
    provider: "google",
    thinkingLevel: "medium",
    // Intro rate through 2026-12-31; $1.50 / $7.50 from 2027-01-01. After validThrough the
    // adapter reports cost status "rate_expired" instead of a wrong number.
    pricing: {
      inputUsdPerMTok: 0.75,
      outputUsdPerMTok: 3.75,
      validThrough: "2026-12-31",
      source: GOOGLE_PRICING,
    },
  },
  "gemini-3.5-flash-lite": {
    provider: "google",
    thinkingLevel: "medium",
    pricing: { inputUsdPerMTok: 0.3, outputUsdPerMTok: 2.5, source: GOOGLE_PRICING },
  },
} as const satisfies Readonly<Record<string, ModelPreset>>;

/** Model ids in the Index v0 matrix. */
export type IndexV0Model = keyof typeof INDEX_V0_PRESETS;
