import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatCi95,
  formatPercent,
  formatSeconds,
  formatSteps,
  formatUsd,
  loadLeaderboard,
  parseAggregatePayload,
} from "../src/lib/leaderboard";

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tote-site-lb-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("leaderboard aggregate loader", () => {
  it("falls back to clearly marked sample data when index/results/aggregates/ is absent", () => {
    const emptyRepo = createTempRepo();
    const data = loadLeaderboard({ repoRoot: emptyRepo });

    expect(data.source).toBe("sample");
    expect(data.isSample).toBe(true);
    expect(data.hasRealModelResults).toBe(false);
    expect(data.note.toLowerCase()).toContain("sample data, not results");
    expect(data.runs.length).toBeGreaterThan(0);
    expect(data.runs.every((run) => run.kind === "sample")).toBe(true);
    expect(data.warnings).toEqual([]);
  });

  it("loads committed JSON aggregates from index/results/aggregates/ and sorts by kind then TSR", () => {
    const repo = createTempRepo();
    const aggDir = path.join(repo, "index", "results", "aggregates");
    fs.mkdirSync(aggDir, { recursive: true });

    const referenceRun = {
      runId: "ref-001",
      modelId: "reference-script",
      displayName: "Reference Script",
      provider: "Offline Harness",
      effort: "deterministic",
      kind: "reference",
      mode: "replay",
      generatedAt: "2026-11-28T10:00:00Z",
      tasksTotal: 25,
      attempts: 3,
      metrics: {
        tsr: { rate: 100, passed: 25, total: 25, ci95: [86.7, 100] },
        cmr: { rate: 100, matched: 21, total: 21 },
        cvr: 0,
        far: 0,
        rc: 100,
        se: 4.0,
        te: { prompt: 0, completion: 0, thinking: 0 },
        el: 0.0,
        ic: 0.0,
      },
      groups: [
        { id: "group-1", name: "Exact Attributes", passed: 5, total: 5, rate: 100 },
        { id: "group-6", name: "Impossible Tasks", passed: 3, total: 3, rate: 100 },
      ],
    };

    const zeroCartModelRun = {
      ...referenceRun,
      runId: "model-001",
      modelId: "test-model",
      displayName: "Test Model",
      provider: "Test Lab",
      kind: "model",
      metrics: {
        ...referenceRun.metrics,
        tsr: { rate: 12, passed: 3, total: 25, ci95: [4.2, 30.0] },
        cvr: null,
      },
    };

    fs.writeFileSync(path.join(aggDir, "reference.json"), JSON.stringify(referenceRun), "utf8");
    fs.writeFileSync(
      path.join(aggDir, "models.json"),
      JSON.stringify({ runs: [zeroCartModelRun] }),
      "utf8",
    );

    const data = loadLeaderboard({ repoRoot: repo });
    expect(data.source).toBe("aggregates");
    expect(data.isSample).toBe(false);
    expect(data.hasRealModelResults).toBe(true);
    expect(data.runs.map((r) => r.runId)).toEqual(["model-001", "ref-001"]);
    expect(data.runs[0]?.metrics.cvr).toBeNull();
    expect(formatPercent(data.runs[0]?.metrics.cvr ?? null)).toBe("n/a");
    expect(formatUsd(0.058)).toBe("$0.058");
  });

  it("accepts null for rc, te.thinking, and every nullable index metric, formatting them as n/a", () => {
    const repo = createTempRepo();
    const aggDir = path.join(repo, "index", "results", "aggregates");
    fs.mkdirSync(aggDir, { recursive: true });

    const providerOneAttempt = {
      runId: "provider-001",
      modelId: "example-provider-model",
      displayName: "Provider Model (1 attempt)",
      provider: "Example Lab",
      effort: "default",
      kind: "model",
      mode: "replay",
      generatedAt: "2026-12-01",
      tasksTotal: 25,
      attempts: 1,
      metrics: {
        tsr: { rate: 60.0, passed: 15, total: 25, ci95: [40.7, 76.6] },
        cmr: { rate: 52.4, matched: 11, total: 21 },
        cvr: 25.0,
        far: 33.3,
        rc: null,
        se: 6.2,
        te: { prompt: 18000, completion: 1500, thinking: null },
        el: 12.4,
        ic: 0.042,
      },
      groups: [{ id: "group-1", name: "Exact Attributes", passed: 4, total: 5, rate: 80.0 }],
    };

    const allNullMetricsRun = {
      runId: "provider-002",
      modelId: "empty-scored-run",
      displayName: "All Null Metrics Run",
      provider: "Example Lab",
      effort: "default",
      kind: "model",
      mode: "replay",
      generatedAt: "2026-12-01",
      tasksTotal: 25,
      attempts: 1,
      metrics: {
        tsr: { rate: null, passed: 0, total: 0, ci95: null },
        cmr: { rate: null, matched: 0, total: 0 },
        cvr: null,
        far: null,
        rc: null,
        se: null,
        te: { prompt: null, completion: null, thinking: null },
        el: null,
        ic: null,
      },
      groups: [{ id: "group-1", name: "Exact Attributes", passed: 0, total: 0, rate: null }],
    };

    fs.writeFileSync(
      path.join(aggDir, "providers.json"),
      JSON.stringify({ runs: [allNullMetricsRun, providerOneAttempt] }),
      "utf8",
    );

    const data = loadLeaderboard({ repoRoot: repo });
    expect(data.source).toBe("aggregates");
    expect(data.runs.map((r) => r.runId)).toEqual(["provider-001", "provider-002"]);

    const first = data.runs[0];
    expect(first?.metrics.rc).toBeNull();
    expect(first?.metrics.te.thinking).toBeNull();

    const second = data.runs[1];
    expect(second?.metrics.tsr.rate).toBeNull();
    expect(second?.metrics.tsr.ci95).toBeNull();
    expect(second?.metrics.cmr.rate).toBeNull();
    expect(second?.metrics.cvr).toBeNull();
    expect(second?.metrics.far).toBeNull();
    expect(second?.metrics.rc).toBeNull();
    expect(second?.metrics.se).toBeNull();
    expect(second?.metrics.te).toEqual({ prompt: null, completion: null, thinking: null });
    expect(second?.metrics.el).toBeNull();
    expect(second?.metrics.ic).toBeNull();
    expect(second?.groups[0]?.rate).toBeNull();

    expect(formatPercent(null)).toBe("n/a");
    expect(formatCi95(null)).toBe("n/a");
    expect(formatCi95([86.7, 100])).toBe("86.7% to 100.0%");
    expect(formatSteps(null)).toBe("n/a");
    expect(formatSteps(4.48)).toBe("4.5");
    expect(formatSeconds(null)).toBe("n/a");
    expect(formatSeconds(12.4)).toBe("12.4s");
    expect(formatUsd(null)).toBe("n/a");
  });

  it("loads the committed index/results/aggregates cleanly (reference and model runs)", () => {
    const data = loadLeaderboard();
    expect(data.source).toBe("aggregates");
    expect(data.isSample).toBe(false);
    expect(data.hasRealModelResults).toBe(true);
    expect(data.runs.some((run) => run.kind === "reference")).toBe(true);
    expect(data.runs.some((run) => run.kind === "model")).toBe(true);
  });

  it("falls back to sample data when index/results/aggregates/ has no JSON files", () => {
    const repo = createTempRepo();
    const aggDir = path.join(repo, "index", "results", "aggregates");
    fs.mkdirSync(aggDir, { recursive: true });
    fs.writeFileSync(path.join(aggDir, ".gitkeep"), "", "utf8");

    const data = loadLeaderboard({ repoRoot: repo });
    expect(data.source).toBe("sample");
    expect(data.isSample).toBe(true);
  });

  it("throws instead of falling back to sample data on malformed or schema-mismatched aggregate files", () => {
    const badJsonRepo = createTempRepo();
    const badJsonDir = path.join(badJsonRepo, "index", "results", "aggregates");
    fs.mkdirSync(badJsonDir, { recursive: true });
    fs.writeFileSync(path.join(badJsonDir, "broken.json"), "{not valid json", "utf8");
    expect(() => loadLeaderboard({ repoRoot: badJsonRepo })).toThrow(/Invalid aggregate JSON/);

    const badSchemaRepo = createTempRepo();
    const badSchemaDir = path.join(badSchemaRepo, "index", "results", "aggregates");
    fs.mkdirSync(badSchemaDir, { recursive: true });
    fs.writeFileSync(
      path.join(badSchemaDir, "different-schema.json"),
      JSON.stringify({ model: "ref", tsr: 100 }),
      "utf8",
    );
    expect(() => loadLeaderboard({ repoRoot: badSchemaRepo })).toThrow(/Invalid aggregate JSON/);

    const partialRepo = createTempRepo();
    const partialDir = path.join(partialRepo, "index", "results", "aggregates");
    fs.mkdirSync(partialDir, { recursive: true });
    fs.writeFileSync(
      path.join(partialDir, "mixed.json"),
      JSON.stringify({
        runs: [
          {
            runId: "ref-001",
            modelId: "reference-script",
            displayName: "Reference Script",
            provider: "Offline Harness",
            effort: "deterministic",
            kind: "reference",
            mode: "replay",
            generatedAt: "2026-11-28T10:00:00Z",
            tasksTotal: 25,
            attempts: 3,
            metrics: {
              tsr: { rate: 100, passed: 25, total: 25, ci95: [86.7, 100] },
              cmr: { rate: 100, matched: 21, total: 21 },
              cvr: 0,
              far: 0,
              rc: 100,
              se: 4.0,
              te: { prompt: 0, completion: 0, thinking: 0 },
              el: 0.0,
              ic: 0.0,
            },
            groups: [{ id: "group-1", name: "Exact Attributes", passed: 5, total: 5, rate: 100 }],
          },
          { invalid: true },
        ],
      }),
      "utf8",
    );
    expect(() => loadLeaderboard({ repoRoot: partialRepo })).toThrow(/Invalid aggregate JSON/);
  });

  it("reports warnings and skips malformed entries without crashing in parseAggregatePayload", () => {
    const parsed = parseAggregatePayload([{ bad: true }], "broken.json");
    expect(parsed.runs).toEqual([]);
    expect(parsed.warnings.length).toBe(1);
  });
});
