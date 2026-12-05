import {
  createAnthropicAdapter,
  createGoogleAdapter,
  createOpenAIAdapter,
  createOpenRouterAdapter,
  INDEX_V0_PRESETS,
  ModelAdapterError,
  PROVIDER_KEY_VARIABLES,
  readProviderKey,
  type ModelPreset,
  type ModelProvider,
  type OptedOutModelAdapter,
} from "@tote/agent";
import type { Result, Secret } from "@tote/core";
import { CONFIG_DOCS, type ConfigError, type Env } from "./config.js";

/**
 * Builds the adapter for one model of a provider. model is the part after "provider:".
 * The factory reads its own API key from env (through core's parseSecret) and returns a
 * ConfigError that names the missing or invalid variable. It must return only adapters
 * that send the provider's no-training option (ADR-001 decisions 5 and 7).
 */
export type ModelAdapterFactory = (
  model: string,
  env: Env,
) => Result<OptedOutModelAdapter, ConfigError>;

/** Model providers by the name used before ":" in TOTE_MODEL. */
export type ModelRegistry = ReadonlyMap<string, ModelAdapterFactory>;

/**
 * The variable that states a Google key is on a Cloud project with active billing. The
 * Google adapter refuses free-tier keys, whose content Google uses to improve its products.
 */
export const GOOGLE_TIER_VARIABLE = "GOOGLE_API_TIER";

/** Reads the provider's key, or a ConfigError naming its variable. */
function readKey(provider: ModelProvider, env: Env): Result<Secret, ConfigError> {
  const variable = PROVIDER_KEY_VARIABLES[provider];
  try {
    return { ok: true, value: readProviderKey(provider, env) };
  } catch {
    return {
      ok: false,
      error: {
        message: `${variable} is not set or is not a valid key. The bot with a ${provider} model needs it.`,
        hint: `Add ${variable}=... to .env at the repo root or the current directory. See ${CONFIG_DOCS}.`,
      },
    };
  }
}

/** Runs an adapter constructor and turns its config error into a ConfigError. */
function build(
  provider: ModelProvider,
  create: () => OptedOutModelAdapter,
): Result<OptedOutModelAdapter, ConfigError> {
  try {
    return { ok: true, value: create() };
  } catch (error) {
    if (!(error instanceof ModelAdapterError)) throw error;
    // The message is fixed Tote text and never holds the key (adapters/errors.ts).
    return {
      ok: false,
      error: {
        message: error.message,
        hint: `Check the ${provider} model id. See ${CONFIG_DOCS}.`,
      },
    };
  }
}

const PRESETS: Readonly<Record<string, ModelPreset>> = INDEX_V0_PRESETS;

/**
 * The Index v0 preset of a model, or undefined. The direct providers are priced from a
 * published rate card, so only models with a preset (settings and price) can run.
 */
function presetOf(model: string): ModelPreset | undefined {
  return Object.hasOwn(PRESETS, model) ? PRESETS[model] : undefined;
}

/** The error for a direct-provider model without a preset. Lists the known ones. */
function noPreset(provider: ModelPreset["provider"]): Result<never, ConfigError> {
  const known = Object.keys(PRESETS)
    .filter((id) => PRESETS[id]?.provider === provider)
    .sort()
    .map((id) => `${provider}:${id}`);
  return {
    ok: false,
    error: {
      message: `This build has no settings or price for that ${provider} model.`,
      hint: `Use one of: ${known.join(", ")}. Other models run through openrouter:<organization>/<model>.`,
    },
  };
}

const anthropic: ModelAdapterFactory = (model, env) => {
  const preset = presetOf(model);
  if (preset?.provider !== "anthropic") return noPreset("anthropic");
  const key = readKey("anthropic", env);
  if (!key.ok) return key;
  const { effort, pricing } = preset;
  return build("anthropic", () =>
    createAnthropicAdapter({ model, apiKey: key.value, effort, pricing }),
  );
};

const openai: ModelAdapterFactory = (model, env) => {
  const preset = presetOf(model);
  if (preset?.provider !== "openai") return noPreset("openai");
  const key = readKey("openai", env);
  if (!key.ok) return key;
  const { reasoningEffort, pricing } = preset;
  return build("openai", () =>
    createOpenAIAdapter({ model, apiKey: key.value, reasoningEffort, pricing }),
  );
};

const google: ModelAdapterFactory = (model, env) => {
  const preset = presetOf(model);
  if (preset?.provider !== "google") return noPreset("google");
  const key = readKey("google", env);
  if (!key.ok) return key;
  if (env[GOOGLE_TIER_VARIABLE]?.trim() !== "paid") {
    return {
      ok: false,
      error: {
        message: `${GOOGLE_TIER_VARIABLE} is not set to paid. Google uses free-tier API content to improve its products, so Tote runs Gemini only on a paid key.`,
        hint: `If GOOGLE_API_KEY belongs to a Cloud project with an active billing account, add ${GOOGLE_TIER_VARIABLE}=paid to .env. See ${CONFIG_DOCS}.`,
      },
    };
  }
  const { thinkingLevel, pricing } = preset;
  return build("google", () =>
    createGoogleAdapter({ model, apiKey: key.value, tier: "paid", thinkingLevel, pricing }),
  );
};

const openrouter: ModelAdapterFactory = (model, env) => {
  const key = readKey("openrouter", env);
  if (!key.ok) return key;
  return build("openrouter", () => createOpenRouterAdapter({ model, apiKey: key.value }));
};

/**
 * Providers this build of the bot can run. anthropic, openai and google take the Index v0
 * models (INDEX_V0_PRESETS); openrouter passes any OpenRouter model slug through and
 * routes it only to zero data retention endpoints. Tests pass their own registry with a
 * scripted fake adapter.
 *
 * Copied from the CLI. Surfaces must not import each other (ADR-001 decision 1). Moving
 * this into @tote/agent needs lead's approval.
 */
export const MODEL_PROVIDERS: ModelRegistry = new Map<string, ModelAdapterFactory>([
  ["anthropic", anthropic],
  ["google", google],
  ["openai", openai],
  ["openrouter", openrouter],
]);

const PROVIDER = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * Splits "provider:model" and builds the adapter from the registry. source names the
 * variable the id came from, so the error says where to fix it.
 */
export function selectModel(
  modelId: string,
  source: string,
  registry: ModelRegistry,
  env: Env,
): Result<OptedOutModelAdapter, ConfigError> {
  const colon = modelId.indexOf(":");
  const provider = colon > 0 ? modelId.slice(0, colon) : "";
  const model = colon > 0 ? modelId.slice(colon + 1) : "";
  const available = [...registry.keys()].sort().join(", ") || "none in this build";
  if (!PROVIDER.test(provider) || model === "") {
    return {
      ok: false,
      error: {
        message: `${source} must have the form provider:model.`,
        hint: `For example anthropic:claude-sonnet-5-5. Available providers: ${available}.`,
      },
    };
  }
  const factory = registry.get(provider);
  if (factory === undefined) {
    return {
      ok: false,
      error: {
        message: `${source} names provider "${provider}", which this build cannot run.`,
        hint: `Available providers: ${available}.`,
      },
    };
  }
  return factory(model, env);
}
