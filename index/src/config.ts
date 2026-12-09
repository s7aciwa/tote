/**
 * Run configuration (index/config/*.json) and the budget policy. The budget cap defaults
 * to 0 USD; while it is 0 only the scripted reference adapter may run.
 */
import { z } from "zod";
import { readJsonFile } from "./data.js";
import { IndexError } from "./errors.js";

const price = z.strictObject({
  /** USD per 1,000,000 input tokens. */
  inputUsdPerMTok: z.number().nonnegative(),
  /** USD per 1,000,000 output tokens, thinking included (methodology section 9). */
  outputUsdPerMTok: z.number().nonnegative(),
  /**
   * The model's input limit (context window) in tokens. The reserve of a step uses the
   * smaller of this and the bound read from the step's input size (budget.ts).
   */
  maxInputTokensPerStep: z.number().int().positive(),
  /**
   * The model's own output limit in tokens, thinking included: the most one request can
   * produce. It must be the provider's limit, not a wish. When maxTokens is omitted, the
   * request sends no max_tokens and this limit is what the step reserve uses.
   */
  maxOutputTokensPerStep: z.number().int().positive(),
  /**
   * Optional cap sent as max_tokens and used as the output reserve. When omitted, the
   * reserve stays on maxOutputTokensPerStep and the request sends no max_tokens. It cannot
   * exceed maxOutputTokensPerStep.
   */
  maxTokens: z.number().int().positive().optional(),
  /** A higher rate for prompts above a size (Haiku 5.5 above 100,000 input tokens). */
  longPrompt: z
    .strictObject({
      aboveInputTokens: z.number().int().positive(),
      inputUsdPerMTok: z.number().nonnegative(),
      outputUsdPerMTok: z.number().nonnegative(),
    })
    .optional(),
});

/** A model's price entry. */
export type ModelPrice = z.infer<typeof price>;

/** Optional leaderboard labels (site/src/lib/leaderboard.ts: displayName, effort). */
const labels = {
  /** Name shown on the leaderboard. Default: "Reference script", or the model id. */
  displayName: z.string().trim().min(1).max(80).optional(),
  /** Reasoning effort shown on the leaderboard. Default: "deterministic", or "default". */
  effort: z.string().trim().min(1).max(40).optional(),
  /**
   * tote runs the deterministic agent. prompt_only runs the Index ablation arm, which does
   * not check constraints in code. Default tote, so a config that omits it stays on the agent.
   */
  variant: z.enum(["tote", "prompt_only"]).default("tote"),
  /**
   * Required when variant is prompt_only: the id of the tote model this arm is paired with.
   * A tote model does not set it.
   */
  pair: z.string().min(1).optional(),
};

const model = z.discriminatedUnion("kind", [
  /** The deterministic reference script. Free: it calls no provider. */
  z.strictObject({ id: z.string().min(1), kind: z.literal("scripted"), ...labels }),
  /** A provider model through an @tote/agent adapter. Not enabled in v0. */
  z.strictObject({
    id: z.string().min(1),
    kind: z.literal("provider"),
    ...labels,
    provider: z.enum(["anthropic", "openai", "google", "openrouter"]),
    model: z.string().min(1),
    /**
     * HTTP attempts the adapter may make for one step (its retry.maxAttempts), 1 to 4,
     * default 2. A failed attempt may be billed, so the step reserve is this many times
     * the worst case of one attempt.
     */
    maxAttemptsPerStep: z.number().int().min(1).max(4).default(2),
  }),
]);

/** One configured model. */
export type ModelConfig = z.infer<typeof model>;

const config = z.strictObject({
  $comment: z.string().optional(),
  /** Name of the aggregate file under results/aggregates/. */
  label: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  /** Runs offline only (Mode B). */
  mode: z.literal("replay"),
  /** Which catalog, tasks and reference plan to load. Default v0. */
  suite: z.enum(["v0", "v1"]).default("v0"),
  /** Hard cap on model spend for the whole run, in USD. Default 0. */
  budgetUsd: z.number().nonnegative().default(0),
  /** Attempts per task. Published metrics use attempt 1; RC needs 3. */
  attempts: z.number().int().min(1).max(10).default(3),
  limits: z
    .strictObject({
      /** Tool executions per task (methodology section 7: 15). Misses count. */
      maxToolCalls: z.number().int().positive().default(15),
      /** Model steps per task: the tool budget plus one final answer. */
      maxSteps: z.number().int().positive().default(16),
      /** Wall-clock limit of one task run: 15 tool turns of 120 s. */
      taskTimeoutMs: z.number().int().positive().default(1_800_000),
    })
    .prefault({}),
  models: z.array(model).min(1),
  /** Price table by model id. Required for every non-scripted model. */
  prices: z.record(z.string(), price).default({}),
});

/** A validated run config, defaults applied. */
export type RunConfig = z.infer<typeof config>;

/** Parses a config value. Throws IndexError "invalid_config". */
export function parseRunConfig(raw: unknown): RunConfig {
  const parsed = config.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined ? "" : ` at ${issue.path.join(".")}: ${issue.message}`;
    throw new IndexError("invalid_config", `The run config is invalid${where}.`);
  }
  const ids = parsed.data.models.map((entry) => entry.id);
  if (new Set(ids).size !== ids.length) {
    throw new IndexError("invalid_config", "Model ids in the run config must be unique.");
  }
  const byId = new Map(parsed.data.models.map((entry) => [entry.id, entry]));
  const seenPairs = new Set<string>();
  for (const entry of parsed.data.models) {
    if (entry.variant === "prompt_only") {
      if (entry.pair === undefined) {
        throw new IndexError(
          "invalid_config",
          `Model ${entry.id} is prompt_only and needs pair, the id of its tote arm.`,
        );
      }
      const tote = byId.get(entry.pair);
      if (tote === undefined || tote.variant !== "tote") {
        throw new IndexError(
          "invalid_config",
          `Model ${entry.id} pairs with ${entry.pair}, which is not a tote model in this config.`,
        );
      }
      if (seenPairs.has(entry.pair)) {
        throw new IndexError(
          "invalid_config",
          `Tote model ${entry.pair} is paired with more than one prompt_only model.`,
        );
      }
      seenPairs.add(entry.pair);
    } else if (entry.pair !== undefined) {
      throw new IndexError(
        "invalid_config",
        `Model ${entry.id} is variant tote and must not set pair.`,
      );
    }
  }
  return parsed.data;
}

/** Loads a config file. */
export function loadRunConfig(path: string): RunConfig {
  try {
    return readJsonFile(path, z.unknown().transform(parseRunConfig));
  } catch (error) {
    if (error instanceof IndexError && error.code === "invalid_data") {
      throw new IndexError("invalid_config", error.message);
    }
    throw error;
  }
}

/** HTTP attempts per step of a model: 1 for the scripted reference. */
export function attemptsPerStep(model: ModelConfig): number {
  return model.kind === "provider" ? model.maxAttemptsPerStep : 1;
}

/** The zero price of the scripted reference adapter. */
export const FREE: ModelPrice = {
  inputUsdPerMTok: 0,
  outputUsdPerMTok: 0,
  maxInputTokensPerStep: 1,
  maxOutputTokensPerStep: 1,
};

/**
 * Checks the budget policy before anything runs: with a cap of 0, every model must be the
 * scripted reference; every other model needs a price entry. Returns each model's price.
 */
export function checkBudgetPolicy(run: RunConfig): ReadonlyMap<string, ModelPrice> {
  const prices = new Map<string, ModelPrice>();
  for (const entry of run.models) {
    if (entry.kind === "scripted") {
      prices.set(entry.id, FREE);
      continue;
    }
    if (run.budgetUsd <= 0) {
      throw new IndexError(
        "budget_required",
        `Model ${entry.id} is not the scripted reference and the budget cap is 0 USD. Only the maintainer sets a budget.`,
      );
    }
    const entryPrice = run.prices[entry.id];
    if (entryPrice === undefined) {
      throw new IndexError("budget_required", `Model ${entry.id} has no entry in prices.`);
    }
    if (
      entryPrice.maxTokens !== undefined &&
      entryPrice.maxTokens > entryPrice.maxOutputTokensPerStep
    ) {
      throw new IndexError(
        "invalid_config",
        `Model ${entry.id} maxTokens is above maxOutputTokensPerStep.`,
      );
    }
    prices.set(entry.id, entryPrice);
  }
  return prices;
}
