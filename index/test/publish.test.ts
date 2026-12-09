// Public export: one JSONL line per task run, and no key, header, buyer IP, continue_url
// or environment value. The sentinels are the ones core and the e2e suite already use.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INDEX_ROOT } from "../src/data.js";
import { publicJsonl } from "../src/publish.js";
import { readAggregate } from "../src/scoring.js";
import { SANITIZED_CONTINUE_URL } from "../src/wire.js";

/** A fake token, joined so a secret scanner does not see one literal. */
const TOKEN = ["shpat", "9f8e7d6c5b4a39281706f5e4d3c2b1a0"].join("_");
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzZW50aW5lbCJ9.c2VudGluZWxzaWc";
const IPV4 = "10.13.37.42";
const IPV6 = "::ffff:192.168.77.7";
const KEY_URL = "https://sentinel-shop.example/checkouts/c1?key=SENTINELKEY4242";
const E2E = "E2E-SENTINEL-7731";
const BUYER_IP = "8.8.4.4";
const ENV_VALUE = `sk-or-v1-${E2E}`;
const HANDOFF = `handoff_${"Ab12".repeat(6)}`;

const SENTINELS = [
  TOKEN,
  JWT,
  IPV4,
  IPV6,
  KEY_URL,
  E2E,
  BUYER_IP,
  ENV_VALUE,
  SANITIZED_CONTINUE_URL,
  HANDOFF,
  "continue_url",
];

function rawRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    modelId: "claude-haiku-5-5",
    taskId: "T01",
    attempt: 1,
    status: "scored",
    outcome: "handoff_ready",
    pass: true,
    failures: [],
    steps: 4,
    toolCalls: 3,
    tokens: { input: 10, output: 2, thinking: null },
    inferenceMs: 1.5,
    costUsd: 0.001,
    ...overrides,
  };
}

describe("public JSONL", () => {
  it("keeps the safe fields and drops everything else", () => {
    const published = publicJsonl(
      {
        runId: "2026-12-02T01-06-03-556Z",
        runs: [rawRun({ replay: { searches: [{ query: "shoes" }] }, cart: [{ variantId: "x" }] })],
      },
      [],
    );
    expect(published.runs).toEqual([
      {
        modelId: "claude-haiku-5-5",
        taskId: "T01",
        attempt: 1,
        status: "scored",
        outcome: "handoff_ready",
        pass: true,
        failures: [],
        steps: 4,
        toolCalls: 3,
        tokens: { input: 10, output: 2, thinking: null },
        inferenceMs: 1.5,
        costUsd: 0.001,
      },
    ]);
    expect(published.text).not.toContain("replay");
    expect(published.text).not.toContain("variantId");
  });

  it("drops keys, headers, buyer IPs, continue_url values and env values", () => {
    const published = publicJsonl(
      {
        runId: "run-1",
        runs: [
          rawRun({
            outcome: `handoff_ready ${ENV_VALUE}`,
            failures: [
              `Authorization: Bearer ${ENV_VALUE}`,
              `buyer ${BUYER_IP} and ${IPV4}`,
              `see ${SANITIZED_CONTINUE_URL} and continue_url ${KEY_URL}`,
              HANDOFF,
              TOKEN,
              JWT,
              IPV6,
            ],
            headers: { Authorization: `Bearer ${ENV_VALUE}` },
            buyerIp: BUYER_IP,
            env: { OPENROUTER_API_KEY: ENV_VALUE },
          }),
        ],
      },
      [ENV_VALUE, BUYER_IP, IPV4, IPV6, TOKEN, JWT, E2E],
    );
    for (const sentinel of SENTINELS) {
      expect(published.text, sentinel).not.toContain(sentinel);
    }
    expect(published.text).not.toContain("Authorization");
    expect(published.text).not.toContain("buyerIp");
    expect(published.text).not.toContain("OPENROUTER_API_KEY");
    expect(published.text).toContain("handoff_ready");
    expect(published.runs[0]?.modelId).toBe("claude-haiku-5-5");
    expect(published.runs[0]?.pass).toBe(true);
  });
});

describe("stored aggregates", () => {
  it("still reads a version 2 file that has no repro", () => {
    const stored = readAggregate({
      schemaVersion: 2,
      runs: [{ modelId: "reference-script", metrics: { tsr: { rate: 100 } } }],
    });
    expect(stored.schemaVersion).toBe(2);
    expect(stored.runs[0]?.repro).toBeUndefined();
  });

  it("requires repro on a version 3 file", () => {
    expect(() => readAggregate({ schemaVersion: 3, runs: [{ modelId: "m" }] })).toThrow(
      /missing repro/,
    );
  });
});

describe("published openrouter run", () => {
  it("matches the committed aggregate and holds no continue_url", () => {
    const text = readFileSync(
      join(INDEX_ROOT, "results", "public", "2026-12-02T01-06-03-556Z.jsonl"),
      "utf8",
    );
    const lines = text.trim().split("\n");
    expect(lines).toHaveLength(75);
    expect(text).not.toMatch(/continue_?url/i);
    expect(text).not.toMatch(/handoff_[A-Za-z0-9_-]{16,}/);
    const passes = new Map<string, number>();
    for (const line of lines) {
      const row: unknown = JSON.parse(line);
      if (typeof row !== "object" || row === null || !("modelId" in row) || !("pass" in row)) {
        throw new Error("public line is missing modelId or pass");
      }
      const modelId = Reflect.get(row, "modelId");
      const pass = Reflect.get(row, "pass");
      if (typeof modelId !== "string" || typeof pass !== "boolean") {
        throw new Error("public line has the wrong types");
      }
      passes.set(modelId, (passes.get(modelId) ?? 0) + (pass ? 1 : 0));
    }
    expect(passes.get("claude-haiku-5-5")).toBe(22);
    expect(passes.get("gpt-6-luna")).toBe(23);
    expect(passes.get("gemini-3.5-flash-lite")).toBe(25);
    const aggregate = readAggregate(
      JSON.parse(
        readFileSync(join(INDEX_ROOT, "results", "aggregates", "v0-openrouter.json"), "utf8"),
      ),
    );
    expect(aggregate.schemaVersion).toBe(3);
    expect(aggregate.runs.map((run) => run.repro?.apiModelId)).toEqual([
      "anthropic/claude-haiku-5.5",
      "openai/gpt-6-luna",
      "google/gemini-3.5-flash-lite",
    ]);
    expect(aggregate.runs.every((run) => run.repro?.providerRoute === "OpenRouter")).toBe(true);
    expect(aggregate.runs.every((run) => run.repro?.catalog === "synthetic")).toBe(true);
    expect(aggregate.runs.every((run) => run.repro?.runDate === "2026-12-02")).toBe(true);
  });
});
