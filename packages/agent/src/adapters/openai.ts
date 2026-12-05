// OpenAI Responses API adapter (POST /v1/responses).
//
// Request shape (docs/index/methodology.md section 7, "Request Shapes"): both Index models
// use the Responses API, with reasoning.effort "medium" for gpt-6.1-sol and "none" for
// gpt-6-luna. Tool calling for gpt-6.1-sol requires /v1/responses,
// https://developers.openai.com/api/docs/models/gpt-6.1-sol (fetched 2026-11-12). No
// temperature or top_p is set. reasoning.summary is suppressed (the SDK would otherwise
// add "detailed"), so the request carries only the fields the methodology names.
//
// trainingOptOut "sent": the adapter sends store: false on every request, so the response
// is not kept for later retrieval (store "Defaults to true when omitted", "response data
// will be stored for at least 30 days" when true,
// https://developers.openai.com/api/docs/api-reference/responses/create), and "data sent
// to the OpenAI API is not used to train or improve OpenAI models (unless you explicitly
// opt in ...)", https://developers.openai.com/api/docs/guides/your-data (both fetched
// 2026-11-12). Abuse-monitoring logs (up to 30 days) still apply; only Zero Data Retention,
// approved per organization by OpenAI, removes them.
import { createOpenAI } from "@ai-sdk/openai";
import type { Secret } from "@tote/core";
import { ModelAdapterError } from "./errors.js";
import { createRequestGuard, createSdkAdapter } from "./sdk-adapter.js";
import type { CommonAdapterConfig, ProviderModelAdapter } from "./types.js";

/** Pinned so an OPENAI_BASE_URL variable can never redirect prompts or the key. */
export const OPENAI_BASE_URL = "https://api.openai.com/v1";

/** Values of reasoning.effort on the Responses API. */
export type OpenAIReasoningEffort =
  "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** Configuration for createOpenAIAdapter. */
export interface OpenAIAdapterConfig extends CommonAdapterConfig {
  /** OPENAI_API_KEY through readProviderKey. */
  readonly apiKey: Secret;
  /** Index v0: "medium" for gpt-6.1-sol, "none" for gpt-6-luna. */
  readonly reasoningEffort: OpenAIReasoningEffort;
}

const EFFORTS: ReadonlySet<string> = new Set([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/** Creates an adapter for one OpenAI model on the Responses API. One request per step. */
export function createOpenAIAdapter(config: OpenAIAdapterConfig): ProviderModelAdapter {
  if (!EFFORTS.has(config.reasoningEffort)) {
    throw new ModelAdapterError("config", {
      provider: "openai",
      hint: "reasoningEffort must be none, minimal, low, medium, high, xhigh or max.",
    });
  }
  const guard = createRequestGuard(config.fetch);
  const provider = createOpenAI({
    apiKey: config.apiKey.reveal(),
    baseURL: OPENAI_BASE_URL,
    fetch: guard.fetch,
  });
  return createSdkAdapter({
    provider: "openai",
    config,
    cost: { kind: "priced", pricing: config.pricing },
    model: provider.responses(config.model),
    guard,
    callOptions: {
      providerOptions: {
        openai: { reasoningEffort: config.reasoningEffort, store: false, reasoningSummary: null },
      },
    },
  });
}
