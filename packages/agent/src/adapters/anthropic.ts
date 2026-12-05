// Anthropic Messages API adapter.
//
// Request shape (docs/index/methodology.md section 7, "Request Shapes"):
// - output_config.effort per model, https://platform.claude.com/docs/en/build-with-claude/effort
//   (fetched 2026-11-12). Sent through the SDK's providerOptions.anthropic.effort.
// - max_tokens 128000: thinking counts toward max_tokens, and a low cap stops after the
//   thinking block before the tool call (same page).
// - No temperature, top_p or top_k: anthropic-version 2026-10-21 returns HTTP 400 for them
//   on Claude 5.5 models, https://platform.claude.com/docs/en/about-claude/model-deprecations
//   (fetched 2026-11-12). No thinking field: budget_tokens returns 400 on these models.
//
// trainingOptOut "sent" applies by API terms: "Anthropic may not train models on Customer
// Content from Services", https://www.anthropic.com/legal/commercial-terms section B, and
// "By default, we will not use your inputs or outputs from our commercial products (e.g.
// Claude for Work, Anthropic API ...) to train our models",
// https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training
// (both fetched 2026-11-12). The API has no per-request retention field.
import { createAnthropic } from "@ai-sdk/anthropic";
import type { Secret } from "@tote/core";
import { ModelAdapterError } from "./errors.js";
import { createRequestGuard, createSdkAdapter } from "./sdk-adapter.js";
import type { CommonAdapterConfig, ProviderModelAdapter } from "./types.js";

/** Pinned so an ANTHROPIC_BASE_URL variable can never redirect prompts or the key. */
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1";

/** API version from methodology section 7. */
export const ANTHROPIC_API_VERSION = "2026-10-21";

/** Default max_tokens for agentic tool use (methodology section 7). */
export const ANTHROPIC_DEFAULT_MAX_TOKENS = 128000;

/** Values of output_config.effort. */
export type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";

/** Configuration for createAnthropicAdapter. */
export interface AnthropicAdapterConfig extends CommonAdapterConfig {
  /** ANTHROPIC_API_KEY through readProviderKey. */
  readonly apiKey: Secret;
  /** Index v0: "high" for claude-sonnet-5-5, "medium" for claude-haiku-5-5. */
  readonly effort: AnthropicEffort;
  /** Default 128000. */
  readonly maxOutputTokens?: number;
}

const EFFORTS: ReadonlySet<string> = new Set(["low", "medium", "high", "xhigh", "max"]);

/** Creates an adapter for one Claude model. One request per step, no SDK loop. */
export function createAnthropicAdapter(config: AnthropicAdapterConfig): ProviderModelAdapter {
  if (!EFFORTS.has(config.effort)) {
    throw new ModelAdapterError("config", {
      provider: "anthropic",
      hint: "effort must be low, medium, high, xhigh or max.",
    });
  }
  const maxOutputTokens = config.maxOutputTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS;
  if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1) {
    throw new ModelAdapterError("config", {
      provider: "anthropic",
      hint: "maxOutputTokens must be a positive integer.",
    });
  }
  const guard = createRequestGuard(config.fetch);
  const provider = createAnthropic({
    apiKey: config.apiKey.reveal(),
    baseURL: ANTHROPIC_BASE_URL,
    headers: { "anthropic-version": ANTHROPIC_API_VERSION },
    fetch: guard.fetch,
  });
  return createSdkAdapter({
    provider: "anthropic",
    config,
    cost: { kind: "priced", pricing: config.pricing },
    model: provider.languageModel(config.model),
    guard,
    callOptions: {
      maxOutputTokens,
      providerOptions: { anthropic: { effort: config.effort } },
    },
  });
}
