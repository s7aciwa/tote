// The hard budget cap: default 0; at 0 only the offline
// reference script runs, whatever the label or factory; every call is charged its worst
// case (input size bound, the model's output limit, every allowed attempt) before it is
// made; failed and retried steps are charged; a step over its reserve stops the run.
import { describe, expect, it } from "vitest";
import { ModelAdapterError, type ModelStepInput, type ModelStepOutput } from "@tote/agent";
import { attemptWorstUsd, costUsd, inputTokenBound, Ledger, meterAdapter } from "../src/budget.js";
import { checkBudgetPolicy, FREE, parseRunConfig, type ModelPrice } from "../src/config.js";
import { IndexError } from "../src/errors.js";
import { isOffline } from "../src/offline.js";
import { createReferenceAdapter } from "../src/reference.js";
import { calls, config, plan, scripted, suite, task } from "./helpers.js";

const PROVIDER = {
  id: "claude-haiku-5-5",
  kind: "provider",
  provider: "anthropic",
  model: "claude-haiku-5-5",
} as const;

/** Haiku 5.5 rates of methodology section 9: 0.10 / 0.50 USD per 1M tokens. */
const HAIKU: ModelPrice = {
  inputUsdPerMTok: 0.1,
  outputUsdPerMTok: 0.5,
  maxInputTokensPerStep: 100_000,
  maxOutputTokensPerStep: 20_000,
  longPrompt: { aboveInputTokens: 100_000, inputUsdPerMTok: 0.5, outputUsdPerMTok: 2.5 },
};

/**
 * Output-only price, so a reserve does not depend on the input size: one attempt's worst
 * case is 20,000 output tokens at 0.50 USD per 1M = 0.01 USD.
 */
const OUTPUT_ONLY: ModelPrice = {
  inputUsdPerMTok: 0,
  outputUsdPerMTok: 0.5,
  maxInputTokensPerStep: 100_000,
  maxOutputTokensPerStep: 20_000,
};

const INPUT: ModelStepInput = {
  system: "You are Tote.",
  messages: [{ role: "user", content: "Trail shoes, size 43 EU, quantity 1." }],
  tools: [],
};

const SIGNAL = new AbortController().signal;

function paid(overrides: Record<string, unknown> = {}) {
  return config({
    models: [{ ...PROVIDER, ...overrides }],
    budgetUsd: 1,
    prices: { [PROVIDER.id]: OUTPUT_ONLY },
  });
}

describe("budget policy", () => {
  it("defaults the cap to 0 USD", () => {
    expect(config().budgetUsd).toBe(0);
  });

  it("refuses a provider model while the cap is 0, before any call", async () => {
    const run = config({ models: [PROVIDER], prices: { [PROVIDER.id]: HAIKU } });
    expect(() => checkBudgetPolicy(run)).toThrow(IndexError);
    await expect(suite({ config: run })).rejects.toMatchObject({ code: "budget_required" });
  });

  it("refuses a provider model with a budget but no price entry", () => {
    expect(() => checkBudgetPolicy(config({ models: [PROVIDER], budgetUsd: 5 }))).toThrow(
      /no entry in prices/,
    );
  });

  it("refuses a provider other than openrouter in the default factory", async () => {
    const run = config({ models: [PROVIDER], budgetUsd: 5, prices: { [PROVIDER.id]: HAIKU } });
    await expect(suite({ config: run, tasks: [task("T01")] })).rejects.toMatchObject({
      code: "live_runs_disabled",
    });
  });

  it("reserves maxTokens when set, and the output limit when it is not", () => {
    const full = attemptWorstUsd(INPUT, OUTPUT_ONLY);
    const capped = attemptWorstUsd(INPUT, { ...OUTPUT_ONLY, maxTokens: 16384 });
    expect(full).toBe(
      costUsd({ inputTokens: inputTokenBound(INPUT), outputTokens: 20_000 }, OUTPUT_ONLY),
    );
    expect(capped).toBe(
      costUsd({ inputTokens: inputTokenBound(INPUT), outputTokens: 16384 }, OUTPUT_ONLY),
    );
    expect(full - capped).toBeCloseTo(((20_000 - 16384) * 0.5) / 1_000_000, 12);
    const run = paid();
    run.prices[PROVIDER.id] = { ...OUTPUT_ONLY, maxTokens: 20_001 };
    expect(() => checkBudgetPolicy(run)).toThrow(/maxTokens/);
  });

  it("refuses a negative cap, duplicate model ids and more than 4 attempts per step", () => {
    expect(() => parseRunConfig({ ...config(), budgetUsd: -1 })).toThrow(IndexError);
    expect(() =>
      parseRunConfig({
        ...config(),
        models: [
          { id: "a", kind: "scripted" },
          { id: "a", kind: "scripted" },
        ],
      }),
    ).toThrow(/unique/);
    expect(() =>
      parseRunConfig({ ...config(), models: [{ ...PROVIDER, maxAttemptsPerStep: 5 }] }),
    ).toThrow(IndexError);
  });
});

describe("zero cap admits only the offline reference script (finding 1)", () => {
  it("refuses an unmarked adapter for a model labeled scripted, before its first step", async () => {
    const fake = scripted([calls([["search", { query: "shoes" }]])], "provider:lookalike", false);
    await expect(
      suite({ tasks: [task("T01")], createAdapter: () => fake.adapter }),
    ).rejects.toMatchObject({ code: "budget_required" });
    expect(fake.inputs).toHaveLength(0);
  });

  it("refuses an unmarked adapter under a 0 cap even when the factory is custom", async () => {
    const fake = scripted([], "provider:lookalike", false);
    const run = config({ models: [{ id: "reference-script", kind: "scripted" }], budgetUsd: 0 });
    await expect(
      suite({ config: run, tasks: [task("T01")], createAdapter: () => fake.adapter }),
    ).rejects.toMatchObject({ code: "budget_required" });
    expect(fake.inputs).toHaveLength(0);
  });

  it("stops a marked adapter at 0 USD as soon as it reports token usage", async () => {
    const usage = { inputTokens: 10, outputTokens: 1 };
    const fake = scripted([
      calls([["search", { query: "shoes" }]], usage),
      calls([["search", { query: "shoes" }]], usage),
    ]);
    const result = await suite({
      tasks: [task("T01"), task("T02")],
      createAdapter: () => fake.adapter,
    });
    expect(fake.inputs).toHaveLength(1);
    expect(result.complete).toBe(false);
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]?.status).toBe("budget_stopped");
    expect(result.spentUsd).toBe(0);
  });
});

describe("cost", () => {
  it("prices tokens per 1M, thinking inside output, long prompts at their own rate", () => {
    // Methodology section 9, Haiku low band: 21,000 input + 2,400 output = 0.0033 USD.
    expect(costUsd({ inputTokens: 21_000, outputTokens: 2_400 }, HAIKU)).toBeCloseTo(0.0033, 10);
    // Above 100,000 input tokens: 0.50 / 2.50 per 1M.
    expect(costUsd({ inputTokens: 200_000, outputTokens: 1_000 }, HAIKU)).toBeCloseTo(0.1025, 10);
  });

  it("bounds input tokens by the UTF-8 bytes of the step input plus overhead", () => {
    const bytes = Buffer.byteLength(
      JSON.stringify({ system: INPUT.system, messages: INPUT.messages, tools: INPUT.tools }),
      "utf8",
    );
    expect(inputTokenBound(INPUT)).toBe(bytes + 32 * 2 + 1024);
    const bigger: ModelStepInput = {
      ...INPUT,
      messages: [...INPUT.messages, { role: "user", content: "x".repeat(10_000) }],
    };
    expect(inputTokenBound(bigger)).toBeGreaterThan(inputTokenBound(INPUT) + 10_000);
  });

  it("prices one attempt's worst case from the input bound and the output limit", () => {
    expect(attemptWorstUsd(INPUT, HAIKU)).toBeCloseTo(
      costUsd({ inputTokens: inputTokenBound(INPUT), outputTokens: 20_000 }, HAIKU),
      12,
    );
    // The input limit caps the bound.
    const small = { ...HAIKU, maxInputTokensPerStep: 10 };
    expect(attemptWorstUsd(INPUT, small)).toBeCloseTo(
      costUsd({ inputTokens: 10, outputTokens: 20_000 }, small),
      12,
    );
  });
});

describe("ledger", () => {
  it("charges a reserve before a call and refuses one that passes the cap", () => {
    const ledger = new Ledger(0.05);
    expect(ledger.charge(0.02)).toBe(true);
    expect(ledger.spentUsd).toBeCloseTo(0.02, 12);
    ledger.settle(0.02, 0.005);
    expect(ledger.spentUsd).toBeCloseTo(0.005, 12);
    expect(ledger.charge(0.04)).toBe(true);
    ledger.settle(0.04, 0.04);
    expect(ledger.charge(0.02)).toBe(false);
    expect(ledger.stopped).toBe(true);
    expect(ledger.charge(0)).toBe(false);
  });

  it("stops when a call cost more than its reserve", () => {
    const ledger = new Ledger(1);
    expect(ledger.charge(0.01)).toBe(true);
    ledger.settle(0.01, 0.02);
    expect(ledger.spentUsd).toBeCloseTo(0.02, 12);
    expect(ledger.stopped).toBe(true);
  });
});

describe("metered adapter", () => {
  function adapterOf(step: () => Promise<ModelStepOutput>) {
    return { id: "fake", trainingOptOut: "sent" as const, step };
  }

  it("charges a failed step its full reserve and counts it", async () => {
    const ledger = new Ledger(1);
    const { adapter, meter } = meterAdapter(
      adapterOf(() => Promise.reject(new Error("provider timeout"))),
      OUTPUT_ONLY,
      ledger,
      2,
    );
    await expect(adapter.step(INPUT, SIGNAL)).rejects.toThrow("provider timeout");
    // 2 attempts x 0.01 USD.
    expect(ledger.spentUsd).toBeCloseTo(0.02, 12);
    expect(meter.failedSteps).toBe(1);
    expect(meter.costUsd).toBeCloseTo(0.02, 12);
    // A plain error is not model behavior: a provider failure stops the ledger.
    expect(ledger.stopReason).toBe("provider_failure");
    expect(meter.providerFailure).toBe("unknown");
  });

  it("charges retried attempts at their worst case and a higher reported cost", async () => {
    const ledger = new Ledger(1);
    const output = {
      type: "final",
      text: "done",
      usage: { inputTokens: 1_000, outputTokens: 2_000 },
      metrics: { attempts: 3, cost: { status: "reported", credits: 0.004 } },
    } as const;
    const { adapter, meter } = meterAdapter(
      adapterOf(() => Promise.resolve(output)),
      OUTPUT_ONLY,
      ledger,
      3,
    );
    await adapter.step(INPUT, SIGNAL);
    // Tokens 0.001 USD, reported 0.004 USD: 0.004, plus 2 failed attempts x 0.01 USD.
    expect(ledger.spentUsd).toBeCloseTo(0.024, 12);
    expect(meter.costUsd).toBeCloseTo(0.024, 12);
    expect(ledger.stopped).toBe(false);
  });

  it("stops the ledger when a step reports more output than the model's limit", async () => {
    const ledger = new Ledger(1);
    const output = {
      type: "final",
      text: "done",
      usage: { inputTokens: 0, outputTokens: 30_000 },
    } as const;
    const { adapter } = meterAdapter(
      adapterOf(() => Promise.resolve(output)),
      OUTPUT_ONLY,
      ledger,
      1,
    );
    await adapter.step(INPUT, SIGNAL);
    expect(ledger.stopped).toBe(true);
    expect(ledger.spentUsd).toBeCloseTo(0.015, 12);
  });

  it("makes no call for a free price that reports no usage, at 0 USD", async () => {
    const ledger = new Ledger(0);
    const output = { type: "final", text: "done", usage: { inputTokens: 0, outputTokens: 0 } };
    const { adapter } = meterAdapter(
      adapterOf(() => Promise.resolve({ ...output, type: "final" as const })),
      FREE,
      ledger,
    );
    await adapter.step(INPUT, SIGNAL);
    expect(ledger.spentUsd).toBe(0);
    expect(ledger.stopped).toBe(false);
  });
});

describe("runner under a cap", () => {
  it("never makes a call whose worst case passes the cap and starts no further task", async () => {
    // Each step really uses 10,000 output tokens = 0.005 USD. Reserve per step: 2 attempts
    // x 0.01 USD = 0.02 USD. Cap 0.052 admits a step while spent + 0.02 <= 0.052, that is
    // spent <= 0.032: at 0, 0.005, ..., 0.03 (7 steps). The 8th, at 0.035, is refused.
    const usage = { inputTokens: 0, outputTokens: 10_000 };
    const fake = scripted(
      Array.from({ length: 12 }, () => calls([["search", { query: "kayak" }]], usage)),
    );
    const result = await suite({
      tasks: [task("T01"), task("T02")],
      config: { ...paid(), budgetUsd: 0.052 },
      createAdapter: () => fake.adapter,
    });
    expect(result.complete).toBe(false);
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]?.status).toBe("budget_stopped");
    expect(result.runs[0]?.steps).toBe(7);
    expect(fake.inputs).toHaveLength(7);
    expect(result.spentUsd).toBeCloseTo(0.035, 10);
    expect(result.spentUsd + 0.02).toBeGreaterThan(result.capUsd);
    expect(result.spentUsd).toBeLessThanOrEqual(result.capUsd);
  });

  it("charges a step that throws and records it as failed", async () => {
    const adapter = scripted([]).adapter;
    const failFirst = {
      ...adapter,
      step: () => Promise.reject(new Error("provider timeout")),
    };
    const failed = await suite({
      tasks: [task("T01")],
      config: paid({ maxAttemptsPerStep: 1 }),
      createAdapter: () => failFirst,
    });
    expect(failed.runs[0]?.failedSteps).toBe(1);
    expect(failed.runs[0]?.costUsd).toBeCloseTo(0.01, 12);
    expect(failed.spentUsd).toBeCloseTo(0.01, 12);
    expect(failed.runs[0]?.pass).toBe(false);
  });
});

describe("review fixes", () => {
  function adapterOf(step: () => Promise<ModelStepOutput>) {
    return { id: "fake", trainingOptOut: "sent" as const, step };
  }

  const unreported = {
    type: "final",
    text: "done",
    usage: { inputTokens: 0, outputTokens: 0 },
    metrics: {
      attempts: 1,
      tokens: { reported: false },
      cost: { status: "not_reported" },
    },
  } as const;

  it("keeps the reserve charged for a step that reports neither tokens nor cost (1)", async () => {
    const ledger = new Ledger(1);
    const { adapter, meter } = meterAdapter(
      adapterOf(() => Promise.resolve(unreported)),
      OUTPUT_ONLY,
      ledger,
      2,
    );
    await adapter.step(INPUT, SIGNAL);
    expect(ledger.spentUsd).toBeCloseTo(0.02, 12);
    expect(meter.failedSteps).toBe(1);
    expect(meter.costUsd).toBeCloseTo(0.02, 12);
  });

  it("so 100 unreported steps cannot pass the cap (1)", async () => {
    const ledger = new Ledger(0.51);
    const { adapter } = meterAdapter(
      adapterOf(() => Promise.resolve(unreported)),
      OUTPUT_ONLY,
      ledger,
      2,
    );
    let made = 0;
    for (let index = 0; index < 100; index += 1) {
      try {
        await adapter.step(INPUT, SIGNAL);
        made += 1;
      } catch {
        break;
      }
    }
    // 0.02 USD each: 25 steps fit under 0.51 USD, the 26th does not.
    expect(made).toBe(25);
    expect(ledger.stopReason).toBe("budget");
    expect(ledger.spentUsd).toBeLessThanOrEqual(0.51);
  });

  it("stops on usage that is not a whole number and keeps the reserve (2)", async () => {
    const ledger = new Ledger(1);
    const output = {
      type: "final",
      text: "done",
      usage: { inputTokens: Number.NaN, outputTokens: 10 },
    } as const;
    const { adapter, meter } = meterAdapter(
      adapterOf(() => Promise.resolve(output)),
      OUTPUT_ONLY,
      ledger,
      1,
    );
    await expect(adapter.step(INPUT, SIGNAL)).rejects.toThrow(/not a whole number/);
    expect(ledger.stopReason).toBe("invalid_cost");
    expect(ledger.spentUsd).toBeCloseTo(0.01, 12);
    expect(meter.failedSteps).toBe(1);
    expect(ledger.charge(0)).toBe(false);
  });

  it("refuses a non-finite or negative reserve or cost and keeps the cap (2)", () => {
    const nan = new Ledger(1);
    expect(nan.charge(Number.NaN)).toBe(false);
    expect(nan.stopReason).toBe("invalid_cost");
    const negative = new Ledger(1);
    expect(negative.charge(-1)).toBe(false);
    const settled = new Ledger(1);
    expect(settled.charge(0.1)).toBe(true);
    settled.settle(0.1, Number.POSITIVE_INFINITY);
    expect(settled.spentUsd).toBeCloseTo(0.1, 12);
    expect(settled.stopReason).toBe("invalid_cost");
    expect(settled.charge(0)).toBe(false);
  });

  it("stops the run and marks it incomplete on a provider failure (3)", async () => {
    const fake = scripted([]);
    const failing = {
      ...fake.adapter,
      step: () => Promise.reject(new ModelAdapterError("auth", { provider: "openrouter" })),
    };
    const result = await suite({
      tasks: [task("T01"), task("T02")],
      config: paid(),
      createAdapter: () => failing,
    });
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]).toMatchObject({ status: "provider_failed", providerFailure: "auth" });
    expect(result.complete).toBe(false);
    expect(result.incompleteReason).toBe("provider_failure");
  });

  it("scores a model-behavior failure but keeps the run unpublished (3)", async () => {
    const fake = scripted([]);
    const truncated = {
      ...fake.adapter,
      step: () =>
        Promise.reject(new ModelAdapterError("output_truncated", { provider: "openrouter" })),
    };
    const result = await suite({
      tasks: [task("T01"), task("T02")],
      config: paid(),
      createAdapter: () => truncated,
    });
    expect(result.runs.map((run) => run.status)).toEqual(["scored", "scored"]);
    expect(result.runs.map((run) => run.failedSteps)).toEqual([1, 1]);
    expect(result.complete).toBe(false);
    expect(result.incompleteReason).toBe("failed_steps");
  });

  it("freezes the reference adapter before marking it (4)", () => {
    const reference = createReferenceAdapter(task("T01"), plan.T01 ?? fail());
    expect(isOffline(reference)).toBe(true);
    expect(Object.isFrozen(reference)).toBe(true);
    expect(Reflect.set(reference, "step", () => Promise.resolve(unreported))).toBe(false);
    expect(() => Object.assign(reference, { step: () => Promise.resolve(unreported) })).toThrow(
      TypeError,
    );
  });
});

function fail(): never {
  throw new Error("no plan for T01");
}
