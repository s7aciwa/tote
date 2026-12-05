// OpenRouter adapter over its OpenAI-compatible Chat Completions API
// (POST https://openrouter.ai/api/v1/chat/completions, Authorization: Bearer key),
// https://openrouter.ai/docs/api-reference/overview (fetched 2026-11-19). It uses the
// chat model of @ai-sdk/openai with a pinned base URL, so no extra dependency.
//
// Data controls, sent on every request in the body's provider object
// (https://openrouter.ai/docs/features/provider-routing, fetched 2026-11-19):
// - zdr: true. "Restrict routing to only ZDR (Zero Data Retention) endpoints." The ZDR page
//   states that this is enforced per request: "When `zdr` is set to `true`, the request will
//   only be routed to ZDR endpoints", https://openrouter.ai/docs/features/zdr (fetched
//   2026-11-19). The same page adds "plus Safety Retention endpoints if your settings allow
//   them"; Safety Retention is "only to detect, investigate, and prevent abuse", not training.
// - data_collection: "deny". "Control whether to use providers that may store data."
//   (default "allow"). The per-request counterpart of the account setting: "If you opt out
//   of training in your account settings, OpenRouter will not route to providers that
//   train.", https://openrouter.ai/docs/features/privacy-and-logging (fetched 2026-11-19).
// trainingOptOut "sent" rests on zdr: true, the control the docs state is enforced per
// request. The fields are written into the JSON body by a fetch wrapper, so no request
// leaves without them, whatever the SDK builds.
//
// When no endpoint of the model meets the routing requirements, OpenRouter answers 503
// "There is no available model provider that meets your routing requirements",
// https://openrouter.ai/docs/api_reference/errors-and-debugging.md (fetched 2026-11-19).
//
// Cost: "Full usage details are always included automatically in every response";
// usage.cost is "The total amount charged to your account" and is given in credits,
// https://openrouter.ai/docs/use-cases/usage-accounting (fetched 2026-11-19). The adapter
// reports that number as is and never derives a USD price.
//
// No HTTP-Referer or X-OpenRouter-Title header is sent: they create a public app page in
// OpenRouter's rankings (https://openrouter.ai/docs/app-attribution), and making anything
// public is for the human owner to decide.
import { createOpenAI } from "@ai-sdk/openai";
import type { Secret } from "@tote/core";
import type { StepCost } from "./pricing.js";
import { createRequestGuard, createSdkAdapter } from "./sdk-adapter.js";
import type { AdapterRuntimeConfig, FetchFunction, ProviderModelAdapter } from "./types.js";

/** Pinned so no variable can redirect prompts or the key. */
export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** The provider routing object sent on every request. */
export const OPENROUTER_DATA_CONTROLS = Object.freeze({
  data_collection: "deny",
  zdr: true,
} as const);

/** Where usage.cost is documented, for Index records. */
export const OPENROUTER_COST_SOURCE =
  "OpenRouter usage.cost in credits, https://openrouter.ai/docs/use-cases/usage-accounting";

/**
 * OpenRouter model slugs: "organization/model", optionally with a variant suffix such as
 * ":free" or ":nitro", for example "anthropic/claude-haiku-5.5".
 */
export const OPENROUTER_MODEL_ID =
  /^[a-z0-9][a-z0-9._-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}(:[a-z]{1,16})?$/;

/** Configuration for createOpenRouterAdapter. */
export interface OpenRouterAdapterConfig extends AdapterRuntimeConfig {
  /** OPENROUTER_API_KEY through readProviderKey. */
  readonly apiKey: Secret;
}

/** Thrown into the SDK when a request body cannot carry the data controls. Never sent. */
class DataControlsError extends Error {
  constructor() {
    super("request body is not a JSON object; request not sent");
    this.name = "DataControlsError";
  }
}

/**
 * Wraps fetch so that every request body is a JSON object with provider set to
 * OPENROUTER_DATA_CONTROLS. A body that is not a JSON object string is refused before
 * anything is sent. baseFetch undefined means globalThis.fetch, read at call time.
 */
export function withDataControls(baseFetch: FetchFunction | undefined): FetchFunction {
  return (input, init) => {
    const raw = init?.body;
    let parsed: unknown;
    try {
      parsed = typeof raw === "string" ? JSON.parse(raw) : undefined;
    } catch {
      parsed = undefined;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return Promise.reject(new DataControlsError());
    }
    const body = JSON.stringify({ ...parsed, provider: { ...OPENROUTER_DATA_CONTROLS } });
    return (baseFetch ?? globalThis.fetch)(input, { ...init, body });
  };
}

/** Reads usage.cost from a Chat Completions response body. */
export function readOpenRouterCost(body: unknown): StepCost {
  const usage = field(body, "usage");
  const cost = field(usage, "cost");
  if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) {
    return { status: "reported", credits: cost, source: OPENROUTER_COST_SOURCE };
  }
  return { status: "not_reported", source: OPENROUTER_COST_SOURCE };
}

function field(value: unknown, name: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, name);
}

/** Creates an adapter for one OpenRouter model. One request per step, no SDK loop. */
export function createOpenRouterAdapter(config: OpenRouterAdapterConfig): ProviderModelAdapter {
  const guard = createRequestGuard(withDataControls(config.fetch));
  const provider = createOpenAI({
    apiKey: config.apiKey.reveal(),
    baseURL: OPENROUTER_BASE_URL,
    fetch: guard.fetch,
  });
  return createSdkAdapter({
    provider: "openrouter",
    config,
    cost: { kind: "reported", read: readOpenRouterCost },
    modelIdPattern: OPENROUTER_MODEL_ID,
    model: provider.chat(config.model),
    guard,
    callOptions: {},
  });
}
