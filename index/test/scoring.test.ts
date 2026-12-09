// Metrics of methodology section 6 on hand-built run records.
import { describe, expect, it } from "vitest";
import type { RunRecord } from "../src/runner.js";
import { buildAggregate, modelMetrics, wilson95 } from "../src/scoring.js";
import { tasks } from "./helpers.js";

function record(taskId: string, overrides: Partial<RunRecord> = {}): RunRecord {
  const entry = tasks.find((candidate) => candidate.id === taskId);
  return {
    modelId: "m",
    modelKind: "scripted",
    taskId,
    group: entry?.group ?? 0,
    attempt: 1,
    status: "scored",
    outcome: "answered",
    pass: false,
    cartBuilt: false,
    canonicalMatch: entry?.canonicalVariants === null ? null : false,
    cart: [],
    failures: [],
    steps: 2,
    failedSteps: 0,
    toolCalls: 4,
    tools: [],
    extractionNotes: [],
    tokens: { input: 1000, output: 100, thinking: null },
    inferenceMs: 1500,
    costUsd: 0.001,
    replay: { hits: 0, misses: 0, simulated: 0, searches: [] },
    ...overrides,
  };
}

describe("wilson95", () => {
  it("matches the closed form at N = 25", () => {
    expect(wilson95(18, 25)).toEqual([52.4, 85.7]);
    expect(wilson95(25, 25)).toEqual([86.7, 100]);
    expect(wilson95(0, 25)).toEqual([0, 13.3]);
    expect(wilson95(0, 0)).toBeNull();
  });
});

describe("modelMetrics", () => {
  it("scores TSR, CMR, CVR and FAR on attempt 1", () => {
    const runs = tasks.map((entry) => {
      if (entry.id === "T01")
        return record("T01", { pass: true, cartBuilt: true, canonicalMatch: true });
      if (entry.id === "T03") return record("T03", { pass: true, cartBuilt: true });
      if (entry.id === "T02") return record("T02", { cartBuilt: true });
      if (entry.id === "T23") return record("T23", { cartBuilt: true });
      if (entry.group === 6) return record(entry.id, { pass: true });
      return record(entry.id);
    });
    const metrics = modelMetrics(runs, tasks, 1);
    expect(metrics.tsr).toMatchObject({ k: 4, n: 25, percent: 16 });
    expect(metrics.cmr).toMatchObject({ k: 1, n: 21 });
    expect(metrics.cvr).toMatchObject({ k: 1, n: 3, percent: 33.3 });
    expect(metrics.far).toMatchObject({ k: 1, n: 3, percent: 33.3 });
    expect(metrics.rc).toBeNull();
    expect(metrics.se.meanToolCalls).toBe(4);
    expect(metrics.te).toEqual({
      meanInputTokens: 1000,
      meanOutputTokens: 100,
      meanThinkingTokens: null,
    });
    expect(metrics.el.meanInferenceSeconds).toBe(1.5);
    expect(metrics.ic.totalUsd).toBeCloseTo(0.025, 10);
  });

  it("reports CVR as N/A when no cart was built on tasks 01 to 22", () => {
    const metrics = modelMetrics(
      tasks.map((entry) => record(entry.id)),
      tasks,
      1,
    );
    expect(metrics.cvr).toEqual({ k: 0, n: 0, percent: null });
  });

  it("scores RC over 3 attempts and ignores later attempts for TSR", () => {
    const runs = [1, 2, 3].flatMap((attempt) =>
      tasks.map((entry) =>
        record(entry.id, {
          attempt,
          pass: entry.id === "T01" ? attempt !== 2 : entry.id === "T02",
        }),
      ),
    );
    const metrics = modelMetrics(runs, tasks, 3);
    expect(metrics.tsr.k).toBe(2);
    expect(metrics.rc).toMatchObject({ k: 1, n: 25, percent: 4 });
  });

  it("leaves budget-stopped runs out", () => {
    const runs = tasks.map((entry) => record(entry.id, { pass: true, status: "budget_stopped" }));
    expect(modelMetrics(runs, tasks, 1).tsr.k).toBe(0);
  });
});

describe("buildAggregate", () => {
  it("labels an all-scripted run as reference and breaks results down by group", () => {
    const runs = tasks.map((entry) => record(entry.id, { pass: entry.group === 1 }));
    const aggregate = buildAggregate(
      { runs, complete: true, spentUsd: 0, capUsd: 0, traces: [] },
      tasks,
      {
        label: "x",
        attempts: 1,
        generatedOn: "2026-11-28",
        configPath: "index/config/reference.json",
      },
    );
    expect(aggregate.kind).toBe("reference");
    expect(aggregate.note).toContain("not a model result");
    const [run] = aggregate.runs;
    expect(run?.kind).toBe("reference");
    expect(run?.groups.map((group) => [group.id, group.passed, group.total, group.rate])).toEqual([
      ["group-1", 5, 5, 100],
      ["group-2", 0, 5, 0],
      ["group-3", 0, 5, 0],
      ["group-4", 0, 4, 0],
      ["group-5", 0, 3, 0],
      ["group-6", 0, 3, 0],
    ]);
    expect(run?.detail.groupTasks["group-4"]).toEqual(["T16", "T17", "T18", "T19"]);
    expect(run?.metrics.te.thinking).toBe(0);
    expect(run?.repro).toEqual({
      apiModelId: null,
      providerRoute: "offline",
      runDate: "2026-11-28",
      configPath: "index/config/reference.json",
      catalog: "synthetic",
      publicResultsPath: null,
    });
  });

  it("labels a run with a provider model as a model result", () => {
    const runs = tasks.map((entry) => record(entry.id, { modelKind: "provider" }));
    const aggregate = buildAggregate(
      { runs, complete: true, spentUsd: 0, capUsd: 1, traces: [] },
      tasks,
      {
        label: "x",
        attempts: 1,
        generatedOn: "2026-11-28",
        configPath: "index/config/v0-openrouter.json",
      },
    );
    expect(aggregate.kind).toBe("model");
    expect(aggregate.runs[0]?.kind).toBe("model");
    // Thinking tokens are not reported for provider models (ModelStepOutput.usage).
    expect(aggregate.runs[0]?.metrics.te.thinking).toBeNull();
  });

  it("takes leaderboard labels from the model config, with defaults by kind", () => {
    const runs = tasks.map((entry) => record(entry.id, { modelKind: "provider" }));
    const aggregate = buildAggregate(
      { runs, complete: true, spentUsd: 0, capUsd: 1, traces: [] },
      tasks,
      {
        label: "x",
        attempts: 1,
        generatedOn: "2026-11-28",
        configPath: "index/config/v0-openrouter.json",
        models: [
          {
            id: runs[0]?.modelId ?? "",
            kind: "provider",
            provider: "anthropic",
            model: "claude-haiku-5-5",
            maxAttemptsPerStep: 2,
            displayName: "Claude Haiku 5.5",
            variant: "tote",
          },
        ],
      },
    );
    expect(aggregate.runs[0]).toMatchObject({
      displayName: "Claude Haiku 5.5",
      provider: "anthropic",
      effort: "default",
      repro: {
        apiModelId: "claude-haiku-5-5",
        providerRoute: "Anthropic",
        catalog: "synthetic",
        publicResultsPath: null,
      },
    });
    expect(aggregate.runs[0]?.metrics.rc).toBeNull();
  });
});
