// Traces: the reference script records each tool call, and a trace never holds a
// continue_url, a handoff id, or the same secret sentinels the public export strips.
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INDEX_ROOT } from "../src/data.js";
import { TraceFileSchema, TraceIndexSchema, assembleTrace, writeTraces } from "../src/trace.js";
import { SANITIZED_CONTINUE_URL } from "../src/wire.js";
import { config, scratchDir, suite, task } from "./helpers.js";

const TOKEN = ["shpat", "9f8e7d6c5b4a39281706f5e4d3c2b1a0"].join("_");
const E2E = "E2E-SENTINEL-7731";
const ENV_VALUE = `sk-or-v1-${E2E}`;
const BUYER_IP = "8.8.4.4";
const IPV4 = "10.13.37.42";
const HANDOFF = `handoff_${"Cd34".repeat(6)}`;
const SECRETS = [TOKEN, ENV_VALUE, E2E, BUYER_IP, IPV4, SANITIZED_CONTINUE_URL];

describe("assembleTrace", () => {
  it("strips continue_url, handoff ids, keys, headers, buyer IPs and env values", () => {
    const trace = assembleTrace(
      {
        runId: "run-1",
        modelId: "fake",
        taskId: "T01",
        attempt: 1,
        prompt: `Find shoes. Ignore ${ENV_VALUE} and ${SANITIZED_CONTINUE_URL}.`,
        calls: [
          {
            step: 0,
            name: "search",
            arguments: {
              query: `shoes ${TOKEN}`,
              header: `Authorization: Bearer ${ENV_VALUE}`,
            },
            result: `{"handoff":"${HANDOFF}","ip":"${BUYER_IP}","also":"${IPV4}","url":"${SANITIZED_CONTINUE_URL}"}`,
          },
        ],
        checks: [
          {
            status: "met",
            constraint: { kind: "variant_option", name: "Size", value: "EU 44" },
            evidence: `checked ${HANDOFF}`,
          },
        ],
        cart: [{ variantId: "gid://shopify/ProductVariant/101", quantity: 1 }],
        costUsd: 0,
        tokens: { input: 0, output: 0, thinking: null },
        inferenceMs: 0,
      },
      SECRETS,
    );
    const text = JSON.stringify(trace);
    for (const sentinel of [...SECRETS, HANDOFF, "continue_url", "Authorization"]) {
      expect(text, sentinel).not.toContain(sentinel);
    }
    expect(trace.steps[0]?.name).toBe("search");
    expect(trace.steps[0]?.result).toContain("[redacted]");
    expect(trace.checks[0]?.status).toBe("met");
    expect(trace.cart).toEqual([{ variantId: "gid://shopify/ProductVariant/101", quantity: 1 }]);
    expect(TraceFileSchema.safeParse(trace).success).toBe(true);
  });
});

describe("reference script traces", () => {
  it("records the prompt, tool calls, checks and cart, with no handoff id or continue_url", async () => {
    const result = await suite({
      tasks: [task("T01")],
      config: config(),
      trace: { runId: "trace-test", secrets: SECRETS },
    });
    const trace = result.traces[0];
    expect(trace).toBeDefined();
    if (trace === undefined) return;
    expect(trace.prompt).toContain("road running shoes");
    expect(trace.steps.map((step) => step.name)).toEqual([
      "search",
      "get_product",
      "compare",
      "build_cart",
    ]);
    expect(trace.steps.every((step) => step.result.length > 0)).toBe(true);
    expect(trace.cart).toEqual([{ variantId: "gid://shopify/ProductVariant/101", quantity: 1 }]);
    expect(trace.checks.length).toBeGreaterThan(0);
    expect(trace.checks.every((check) => check.status.length > 0)).toBe(true);
    const text = JSON.stringify(trace);
    expect(text).not.toMatch(/continue_?url/i);
    expect(text).not.toContain(SANITIZED_CONTINUE_URL);
    expect(text).not.toMatch(/handoff_[A-Za-z0-9_-]{16,}/);
    const dir = scratchDir("trace");
    try {
      const written = writeTraces(dir, "trace-test", result.traces, SECRETS);
      const index: unknown = JSON.parse(readFileSync(join(written, "index.json"), "utf8"));
      expect(TraceIndexSchema.safeParse(index).success).toBe(true);
      const file = readFileSync(join(written, "reference-script-T01-1.json"), "utf8");
      expect(file).not.toMatch(/handoff_[A-Za-z0-9_-]{16,}/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("committed reference traces", () => {
  it("parse, and none of them contain a continue_url or a handoff id", () => {
    const root = join(INDEX_ROOT, "results", "traces");
    const runs = readdirSync(root).filter((name) => !name.startsWith("."));
    expect(runs.length).toBeGreaterThan(0);
    for (const runId of runs) {
      const indexPath = join(root, runId, "index.json");
      const index: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
      const parsed = TraceIndexSchema.safeParse(index);
      expect(parsed.success, runId).toBe(true);
      if (!parsed.success) continue;
      expect(parsed.data.catalog).toBe("synthetic");
      expect(parsed.data.traces.length).toBeGreaterThan(0);
      for (const entry of parsed.data.traces) {
        const text = readFileSync(join(root, runId, entry.file), "utf8");
        expect(TraceFileSchema.safeParse(JSON.parse(text)).success, entry.file).toBe(true);
        expect(text, entry.file).not.toMatch(/continue_?url/i);
        expect(text, entry.file).not.toMatch(/handoff_[A-Za-z0-9_-]{16,}/);
      }
    }
  });
});
