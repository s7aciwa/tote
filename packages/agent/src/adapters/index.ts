// Real model adapters (T-05b, OpenRouter in T-09c). Each one implements OptedOutModelAdapter over the Vercel AI
// SDK provider packages, one HTTP request per step (ADR-001 decision 5).
export {
  ANTHROPIC_API_VERSION,
  ANTHROPIC_BASE_URL,
  ANTHROPIC_DEFAULT_MAX_TOKENS,
  createAnthropicAdapter,
  type AnthropicAdapterConfig,
  type AnthropicEffort,
} from "./anthropic.js";
export { ModelAdapterError, type ModelAdapterErrorCode } from "./errors.js";
export {
  createGoogleAdapter,
  GOOGLE_BASE_URL,
  type GoogleAdapterConfig,
  type GoogleThinkingLevel,
} from "./google.js";
export { PROVIDER_KEY_VARIABLES, readProviderKey } from "./keys.js";
export {
  createOpenAIAdapter,
  OPENAI_BASE_URL,
  type OpenAIAdapterConfig,
  type OpenAIReasoningEffort,
} from "./openai.js";
export {
  createOpenRouterAdapter,
  OPENROUTER_BASE_URL,
  OPENROUTER_COST_SOURCE,
  OPENROUTER_DATA_CONTROLS,
  OPENROUTER_MODEL_ID,
  type OpenRouterAdapterConfig,
} from "./openrouter.js";
export { INDEX_V0_PRESETS, type IndexV0Model, type ModelPreset } from "./presets.js";
export type { LongPromptRate, ModelPricing, StepCost } from "./pricing.js";
export { DEFAULT_ATTEMPT_TIMEOUT_MS } from "./sdk-adapter.js";
export type {
  AdapterRuntimeConfig,
  AdapterStepOutput,
  CommonAdapterConfig,
  FetchFunction,
  ModelProvider,
  ProviderModelAdapter,
  StepMetrics,
  StepTokens,
} from "./types.js";
