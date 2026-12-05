// The real model registry: four providers, each built from its key, ConfigErrors that name
// the variable, and no key in any message. Offline: building an adapter sends nothing.
import { describe, expect, it } from "vitest";
import { USAGE } from "../src/args.js";
import { GOOGLE_TIER_VARIABLE, MODEL_PROVIDERS, selectModel } from "../src/models.js";

const KEYS = {
  ANTHROPIC_API_KEY: "sk-ant-cli-test-0001-not-a-real-key",
  OPENAI_API_KEY: "sk-openai-cli-test-0002-not-a-real-key",
  GOOGLE_API_KEY: "google-cli-test-0003-not-a-real-key",
  OPENROUTER_API_KEY: "sk-or-v1-cli-test-0004-not-a-real-key",
} as const;

const CASES = [
  { id: "anthropic:claude-haiku-5-5", variable: "ANTHROPIC_API_KEY", extra: {} },
  { id: "openai:gpt-6-luna", variable: "OPENAI_API_KEY", extra: {} },
  { id: "google:gemini-3.8-flash", variable: "GOOGLE_API_KEY", extra: { GOOGLE_API_TIER: "paid" } },
  { id: "openrouter:anthropic/claude-haiku-5.5", variable: "OPENROUTER_API_KEY", extra: {} },
] as const;

describe("MODEL_PROVIDERS", () => {
  it("registers exactly anthropic, google, openai and openrouter", () => {
    expect([...MODEL_PROVIDERS.keys()].sort()).toEqual([
      "anthropic",
      "google",
      "openai",
      "openrouter",
    ]);
  });

  it("builds each provider's adapter from its key, opted out of training", () => {
    for (const { id, variable, extra } of CASES) {
      const env = { [variable]: KEYS[variable], ...extra };
      const result = selectModel(id, "TOTE_MODEL", MODEL_PROVIDERS, env);
      if (!result.ok) throw new Error(`${id}: ${result.error.message}`);
      expect(result.value.id).toBe(id);
      expect(result.value.trainingOptOut).toBe("sent");
      expect(JSON.stringify(result.value)).not.toContain(KEYS[variable]);
    }
  });

  it("returns a ConfigError naming the variable when the key is missing or empty", () => {
    for (const { id, variable, extra } of CASES) {
      for (const env of [{ ...extra }, { [variable]: "", ...extra }]) {
        const result = selectModel(id, "TOTE_MODEL", MODEL_PROVIDERS, env);
        expect(result.ok).toBe(false);
        if (result.ok) continue;
        expect(result.error.message).toContain(variable);
        expect(result.error.hint).toContain(`${variable}=`);
      }
    }
  });

  it("does not use another provider's key", () => {
    const result = selectModel("openrouter:openai/gpt-6-luna", "TOTE_MODEL", MODEL_PROVIDERS, {
      OPENAI_API_KEY: KEYS.OPENAI_API_KEY,
    });
    expect(result.ok).toBe(false);
  });

  it("refuses Google without the paid-tier statement", () => {
    for (const tier of [undefined, "", "free", "PAID "]) {
      const env = {
        GOOGLE_API_KEY: KEYS.GOOGLE_API_KEY,
        ...(tier === undefined ? {} : { [GOOGLE_TIER_VARIABLE]: tier }),
      };
      const result = selectModel("google:gemini-3.8-flash", "TOTE_MODEL", MODEL_PROVIDERS, env);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.message).toContain(GOOGLE_TIER_VARIABLE);
      expect(`${result.error.message} ${result.error.hint}`).not.toContain(KEYS.GOOGLE_API_KEY);
    }
  });

  it("refuses direct-provider models without a preset and lists the known ones", () => {
    const env = { ...KEYS };
    for (const [id, known] of [
      ["anthropic:claude-opus-5-5", "anthropic:claude-sonnet-5-5"],
      ["openai:gpt-6.1-sol-pro", "openai:gpt-6.1-sol"],
      ["google:gemini-3.8-pro", "google:gemini-3.5-flash-lite"],
      ["anthropic:gpt-6-luna", "anthropic:claude-haiku-5-5"],
      ["anthropic:constructor", "anthropic:claude-haiku-5-5"],
    ] as const) {
      const result = selectModel(id, "--model", MODEL_PROVIDERS, env);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.hint).toContain(known);
      expect(result.error.hint).toContain("openrouter:");
    }
  });

  it("refuses a malformed OpenRouter slug with a ConfigError", () => {
    for (const model of ["claude-haiku-5-5", "a/b/c", "a/b c"]) {
      const result = selectModel(`openrouter:${model}`, "--model", MODEL_PROVIDERS, KEYS);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error.message).toContain("openrouter");
      expect(`${result.error.message} ${result.error.hint}`).not.toContain(KEYS.OPENROUTER_API_KEY);
    }
  });

  it("splits at the first colon, so OpenRouter variant suffixes pass through", () => {
    const result = selectModel(
      "openrouter:meta-llama/llama-4-scout:free",
      "--model",
      MODEL_PROVIDERS,
      KEYS,
    );
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.id).toBe("openrouter:meta-llama/llama-4-scout:free");
  });

  it("lists every provider and key variable in the help text", () => {
    for (const name of ["anthropic:", "openai:", "google:", "openrouter:"]) {
      expect(USAGE).toContain(name);
    }
    for (const variable of [...Object.keys(KEYS), GOOGLE_TIER_VARIABLE]) {
      expect(USAGE).toContain(variable);
    }
  });
});
