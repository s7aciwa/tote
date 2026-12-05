import type { Clock, RetryPolicy } from "@tote/core";
import type { ModelStepInput, ModelStepOutput, OptedOutModelAdapter } from "../index.js";
import type { ModelPricing, StepCost } from "./pricing.js";

/** Providers with an adapter. */
export type ModelProvider = "anthropic" | "openai" | "google" | "openrouter";

/** The fetch signature the provider SDKs accept. */
export type FetchFunction = typeof globalThis.fetch;

/** Token counts of one step, as reported by the provider. */
export interface StepTokens {
  /** All input tokens, cached or not. Same number as Usage.inputTokens. */
  readonly inputTokens: number;
  /** All output tokens including thinking or reasoning. Same number as Usage.outputTokens. */
  readonly outputTokens: number;
  /** Thinking or reasoning tokens inside outputTokens, when the provider reports them. */
  readonly reasoningTokens?: number;
  /** Input tokens read from the provider's prompt cache, when reported. */
  readonly cachedInputTokens?: number;
  /** False when the provider omitted a token total; the missing count is then 0. */
  readonly reported: boolean;
}

/** Index metrics for one model step. Holds no prompt, response text or secret. */
export interface StepMetrics {
  /** Same as ModelAdapter.id, for example "anthropic:claude-sonnet-5-5". */
  readonly adapterId: string;
  readonly tokens: StepTokens;
  /** Wall-clock time of the step, retries and backoff included. */
  readonly durationMs: number;
  /** HTTP attempts made, 1 when the first attempt succeeded. */
  readonly attempts: number;
  readonly cost: StepCost;
  /** The provider's raw finish reason, for example "end_turn" or "tool_use". */
  readonly finishReason: string | undefined;
}

/** What a provider adapter returns: the loop's step output plus Index metrics. */
export type AdapterStepOutput = ModelStepOutput & { readonly metrics: StepMetrics };

/**
 * A model adapter backed by a provider API. trainingOptOut is "sent": every adapter here
 * sends the provider's no-training or no-retention option, or the provider's API terms
 * exclude training (see each factory and the package README).
 */
export interface ProviderModelAdapter extends OptedOutModelAdapter {
  readonly provider: ModelProvider;
  /** Provider model id, for example "claude-sonnet-5-5" or "anthropic/claude-haiku-5.5". */
  readonly modelId: string;
  step(input: ModelStepInput, signal: AbortSignal): Promise<AdapterStepOutput>;
}

/** Settings every provider factory accepts, pricing aside. */
export interface AdapterRuntimeConfig {
  /** Provider model id. Config, never hardcoded per run. */
  readonly model: string;
  /** Default: core's DEFAULT_RETRY_POLICY (4 attempts, full jitter, Retry-After up to 30 s). */
  readonly retry?: Partial<RetryPolicy>;
  /** Per HTTP attempt. Default 120000 ms, the Index per-turn limit (methodology section 7). */
  readonly attemptTimeoutMs?: number;
  /** Test seam: the HTTP layer. Default: globalThis.fetch at call time. */
  readonly fetch?: FetchFunction;
  /** Test seam: time and sleep for backoff. Default: core's systemClock. */
  readonly clock?: Clock;
  /** Test seam: uniform random in [0, 1) for jitter. Default: Math.random. */
  readonly random?: () => number;
}

/** Settings of the factories that price steps from a published rate card. */
export interface CommonAdapterConfig extends AdapterRuntimeConfig {
  readonly pricing: ModelPricing;
}
