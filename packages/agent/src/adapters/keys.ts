import { parseSecret } from "@tote/core";
import type { Secret } from "@tote/core";
import { ModelAdapterError } from "./errors.js";
import type { ModelProvider } from "./types.js";

/** The .env variable that holds each provider's API key. */
export const PROVIDER_KEY_VARIABLES: Readonly<Record<ModelProvider, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

/**
 * Reads a provider API key from the environment through core's parseSecret, which wraps
 * it as a redacted Secret and registers it with the log scrubber. The caller loads .env
 * first (process.loadEnvFile, ADR-001 decision 7). Throws ModelAdapterError "config"
 * naming the variable when it is unset or empty. The key value is never in the message.
 */
export function readProviderKey(
  provider: ModelProvider,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Secret {
  const variable = PROVIDER_KEY_VARIABLES[provider];
  const parsed = parseSecret(env[variable]);
  if (!parsed.ok) {
    throw new ModelAdapterError("config", {
      provider,
      hint: `Set ${variable} in .env to an API key for a paid ${provider} account.`,
    });
  }
  return parsed.value;
}
