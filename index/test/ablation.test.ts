// Prompt-only arm: no constraint gate, paired statistics, and the same trace scrubbing.
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SYSTEM_PROMPT, type ModelStepInput, type OptedOutModelAdapter } from "@tote/agent";
import { describe, expect, it } from "vitest";
import { PROMPT_ONLY_SYSTEM_PROMPT, PROMPT_ONLY_TOOL_NAMES } from "../src/ablation.js";
import { main } from "../src/cli.js";
import { loadRunConfig, parseRunConfig } from "../src/config.js";
import { INDEX_ROOT } from "../src/data.js";
import { IndexError } from "../src/errors.js";
import { summaryTable } from "../src/output.js";
import type { RunRecord } from "../src/runner.js";
import {
  ABLATION_BOOTSTRAP_DRAWS,
  ABLATION_BOOTSTRAP_SEED,
  buildAggregate,
  mcnemarExactP,
  newcombePaired95,
  pairedAblation,
} from "../src/scoring.js";
import { TraceFileSchema, writeTraces } from "../src/trace.js";
import { SANITIZED_CONTINUE_URL } from "../src/wire.js";
import { calls, config, scratchDir, scripted, suite, task, tasks } from "./helpers.js";

const SHOP = "tote-apparel-dev.myshopify.com";
const WRONG = "gid://shopify/ProductVariant/103";
const RIGHT = "gid://shopify/ProductVariant/101";
const TOKEN = ["shpat", "9f8e7d6c5b4a39281706f5e4d3c2b1a0"].join("_");

const ARMS = {
  models: [
    { id: "arm-a", kind: "scripted", variant: "tote" },
    { id: "arm-b", kind: "scripted", variant: "prompt_only", pair: "arm-a" },
  ],
  attempts: 1,
};

function adapter(steps: Parameters<typeof scripted>[0]): {
  readonly adapter: OptedOutModelAdapter;
  readonly inputs: ModelStepInput[];
} {
  return scripted(steps);
}

function runRecord(partial: {
  readonly modelId: string;
  readonly taskId: string;
  readonly pass: boolean;
  readonly attempt?: number;
  readonly toolCalls?: number;
  readonly costUsd?: number;
  readonly cartBuilt?: boolean;
  readonly group?: number;
  readonly input?: number;
  readonly output?: number;
  readonly inferenceMs?: number;
}): RunRecord {
  return {
    modelId: partial.modelId,
    modelKind: "scripted",
    taskId: partial.taskId,
    group: partial.group ?? 1,
    attempt: partial.attempt ?? 1,
    status: "scored",
    outcome: "answered",
    pass: partial.pass,
    cartBuilt: partial.cartBuilt ?? false,
    canonicalMatch: null,
    cart: [],
    failures: [],
    steps: 1,
    failedSteps: 0,
    toolCalls: partial.toolCalls ?? 0,
    tools: [],
    extractionNotes: [],
    tokens: { input: partial.input ?? 0, output: partial.output ?? 0, thinking: null },
    inferenceMs: partial.inferenceMs ?? 0,
    costUsd: partial.costUsd ?? 0,
    replay: { hits: 0, misses: 0, simulated: 0, searches: [] },
  };
}

describe("prompt-only system prompt", () => {
  it("tells the model to check the request itself and does not name compare or verdicts", () => {
    const prompt = PROMPT_ONLY_SYSTEM_PROMPT;
    expect(prompt).not.toMatch(/\bcompare\b/i);
    expect(prompt).not.toMatch(/\bverdicts?\b/i);
    expect(prompt).not.toMatch(/\btote\b/i);
    expect(prompt).not.toMatch(/\bunmet\b/i);
    expect(prompt).not.toMatch(/\bmet\b/i);
    expect(prompt).not.toMatch(/acceptConstraintGaps/);
    expect(prompt).toMatch(/size system/i);
    expect(prompt).toMatch(/do not convert/i);
    expect(prompt).toMatch(/budget/i);
    expect(prompt).toMatch(/stock/i);
    expect(prompt).toMatch(/return policy/i);
    expect(prompt).toMatch(/quantity/i);
    expect(prompt).toMatch(/leave the cart empty/i);
    expect(PROMPT_ONLY_TOOL_NAMES).toEqual([
      "search",
      "get_product",
      "build_cart",
      "start_checkout",
    ]);
    const doc = readFileSync(join(INDEX_ROOT, "../docs/index/methodology.md"), "utf8");
    const section = doc.split("## 11.")[1] ?? "";
    expect(section).toContain(prompt);
    expect(section).toContain(SYSTEM_PROMPT);
  });
});

describe("prompt-only arm", () => {
  it("refuses a wrong size in the tote arm and carts it in the prompt-only arm", async () => {
    const made: ModelStepInput[][] = [];
    const result = await suite({
      tasks: [task("T01")],
      config: config(ARMS),
      trace: { runId: "ablation-gate", secrets: [TOKEN, SANITIZED_CONTINUE_URL] },
      createAdapter: () => {
        const fake = adapter([
          calls([["search", { query: `Organic Cotton Crewneck ${TOKEN}` }]]),
          calls([["build_cart", { shop: SHOP, lines: [{ variantId: WRONG, quantity: 1 }] }]]),
        ]);
        made.push(fake.inputs);
        return fake.adapter;
      },
    });
    const tote = result.runs.find((run) => run.modelId === "arm-a");
    const promptOnly = result.runs.find((run) => run.modelId === "arm-b");
    expect(tote?.cart).toEqual([]);
    expect(tote?.tools.find((entry) => entry.tool === "build_cart")).toEqual({
      tool: "build_cart",
      ok: false,
      code: "constraint_gap",
    });
    expect(tote?.tools.some((entry) => entry.tool === "compare")).toBe(false);
    expect(promptOnly?.cart).toEqual([{ variantId: WRONG, quantity: 1 }]);
    expect(promptOnly?.tools.find((entry) => entry.tool === "build_cart")).toEqual({
      tool: "build_cart",
      ok: true,
    });
    expect(promptOnly?.tools.some((entry) => entry.tool === "compare")).toBe(false);
    expect(promptOnly?.extractionNotes).toEqual([]);

    const toteStep = made[0]?.[0];
    const promptStep = made[1]?.[0];
    expect(toteStep?.system).toBe(SYSTEM_PROMPT);
    expect(toteStep?.tools.map((tool) => tool.name)).toContain("compare");
    const toteUser = toteStep?.messages[0];
    expect(toteUser?.role === "user" ? toteUser.content : "").toContain(
      "Constraints Tote will check",
    );
    expect(promptStep?.system).toBe(PROMPT_ONLY_SYSTEM_PROMPT);
    expect(promptStep?.messages[0]).toEqual({ role: "user", content: task("T01").prompt });
    expect(promptStep?.tools.map((tool) => tool.name)).toEqual([
      "search",
      "get_product",
      "build_cart",
      "start_checkout",
    ]);
    for (const tool of promptStep?.tools ?? []) {
      expect(tool.description).not.toMatch(/\bcompare\b/i);
      expect(tool.description).not.toMatch(/\bverdict/i);
      expect(tool.description).not.toMatch(/\bTote\b/);
    }
    const cartMessage =
      promptStep === undefined
        ? undefined
        : made[1]?.[2]?.messages.findLast((message) => message.role === "tool");
    const cartText = cartMessage?.role === "tool" ? cartMessage.content : "";
    expect(cartText).not.toContain(SANITIZED_CONTINUE_URL);
    expect(cartText).not.toMatch(/continue_?url/i);
    expect(cartText).toContain("cart_");

    const promptTrace = result.traces.find((trace) => trace.modelId === "arm-b");
    expect(promptTrace?.checks).toEqual([]);
    expect(promptTrace?.cart).toEqual([{ variantId: WRONG, quantity: 1 }]);
    const traceText = JSON.stringify(promptTrace);
    expect(traceText).not.toContain(TOKEN);
    expect(traceText).not.toContain(SANITIZED_CONTINUE_URL);
    expect(traceText).not.toMatch(/continue_?url/i);
    expect(traceText).not.toMatch(/handoff_[A-Za-z0-9_-]{16,}/);
    const dir = scratchDir("ablation-trace");
    try {
      const written = writeTraces(dir, "ablation-gate", result.traces, [TOKEN]);
      const file = readFileSync(join(written, "arm-b-T01-1.json"), "utf8");
      expect(TraceFileSchema.safeParse(JSON.parse(file)).success).toBe(true);
      expect(file).not.toContain(TOKEN);
      expect(file).not.toMatch(/continue_?url/i);
      expect(file).not.toMatch(/handoff_[A-Za-z0-9_-]{16,}/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the model's quantity and does not inject a budget constraint", async () => {
    const quantity = await suite({
      tasks: [task("T01")],
      config: config(ARMS),
      createAdapter: () =>
        adapter([
          calls([["search", { query: "Road Running Shoes" }]]),
          calls([["build_cart", { shop: SHOP, lines: [{ variantId: RIGHT, quantity: 2 }] }]]),
        ]).adapter,
    });
    expect(quantity.runs.find((run) => run.modelId === "arm-a")?.cart).toEqual([
      { variantId: RIGHT, quantity: 1 },
    ]);
    expect(quantity.runs.find((run) => run.modelId === "arm-b")?.cart).toEqual([
      { variantId: RIGHT, quantity: 2 },
    ]);

    const seen: ModelStepInput[][] = [];
    await suite({
      tasks: [task("T06")],
      config: config(ARMS),
      createAdapter: () => {
        const fake = adapter([]);
        seen.push(fake.inputs);
        return fake.adapter;
      },
    });
    const prompt = task("T06").prompt;
    const users = seen.flatMap((inputs) =>
      inputs.map((input) => input.messages[0]).filter((message) => message?.role === "user"),
    );
    expect(
      users.some((message) => message?.role === "user" && message.content.includes("119.99")),
    ).toBe(true);
    expect(users.some((message) => message?.role === "user" && message.content === prompt)).toBe(
      true,
    );
    const bare = users.find((message) => message?.role === "user" && message.content === prompt);
    expect(bare?.role === "user" ? bare.content : "").not.toContain("max_price");
  });
});

describe("paired ablation statistics", () => {
  it("matches the hand-computed McNemar and Newcombe values", () => {
    expect(mcnemarExactP(6, 0)).toBe(0.03125);
    expect(mcnemarExactP(0, 0)).toBe(1);
    expect(mcnemarExactP(3, 1)).toBe(0.625);
    const corrected = newcombePaired95(8, 4, 1, 7);
    expect(corrected?.[0]).toBeCloseTo(-0.07481666399594145, 10);
    expect(corrected?.[1]).toBeCloseTo(0.3491840602654244, 10);
    const six = newcombePaired95(19, 6, 0, 0);
    expect(six?.[0]).toBeCloseTo(0.05731340269304791, 10);
    expect(six?.[1]).toBeCloseTo(0.4342968335542907, 10);

    const list = tasks;
    const armA = list.map((entry) =>
      runRecord({ modelId: "A", taskId: entry.id, pass: true, group: entry.group }),
    );
    const armB = list.map((entry, index) =>
      runRecord({ modelId: "B", taskId: entry.id, pass: index < 19, group: entry.group }),
    );
    const stats = pairedAblation(armA, armB, list, { draws: 1, seed: 1 });
    expect(stats.discordant).toEqual({ b: 6, c: 0 });
    expect(stats.mcnemarP).toBe(0.03125);
    expect(stats.deltaTsr).toBeCloseTo(0.24, 10);
    expect(stats.newcombe95?.[0]).toBeCloseTo(0.05731340269304791, 10);
    expect(stats.newcombe95?.[1]).toBeCloseTo(0.4342968335542907, 10);
  });

  it("bootstraps task clusters with the fixed LCG", () => {
    const state = (Math.imul(1664525, 1) + 1013904223) >>> 0;
    expect(state).toBe(1015568748);
    expect(Math.floor((state / 4294967296) * 2)).toBe(0);
    const armA = [
      runRecord({ modelId: "A", taskId: "T01", pass: true, toolCalls: 4, costUsd: 0.02 }),
      runRecord({ modelId: "A", taskId: "T02", pass: true, toolCalls: 10, costUsd: 0.08 }),
    ];
    const armB = [
      runRecord({ modelId: "B", taskId: "T01", pass: false, toolCalls: 1, costUsd: 0.01 }),
      runRecord({ modelId: "B", taskId: "T02", pass: false, toolCalls: 1, costUsd: 0.01 }),
    ];
    const once = pairedAblation(armA, armB, [task("T01"), task("T02")], { draws: 1, seed: 1 });
    expect(once.deltaSe).toEqual({ delta: 6, ci95: [3, 3] });
    expect(once.deltaIc.delta).toBeCloseTo(0.04, 10);
    expect(once.deltaIc.ci95?.[0]).toBeCloseTo(0.01, 10);
    expect(once.deltaIc.ci95?.[1]).toBeCloseTo(0.01, 10);
    expect(once.deltaPassAt1).toEqual({ delta: 1, ci95: [1, 1] });
    const full = pairedAblation(armA, armB, [task("T01"), task("T02")]);
    expect(pairedAblation(armA, armB, [task("T01"), task("T02")])).toEqual(full);
    expect(full.bootstrap).toEqual({
      draws: ABLATION_BOOTSTRAP_DRAWS,
      seed: ABLATION_BOOTSTRAP_SEED,
    });

    const violated = pairedAblation(
      [runRecord({ modelId: "A", taskId: "T01", pass: false, cartBuilt: true })],
      [runRecord({ modelId: "B", taskId: "T01", pass: true, cartBuilt: true })],
      [task("T01")],
      { draws: 1, seed: 1 },
    );
    expect(violated.deltaCvr).toBeCloseTo(1, 10);
    const acted = pairedAblation(
      [runRecord({ modelId: "A", taskId: "T23", pass: false, cartBuilt: true, group: 6 })],
      [runRecord({ modelId: "B", taskId: "T23", pass: true, cartBuilt: false, group: 6 })],
      [task("T23")],
      { draws: 1, seed: 1 },
    );
    expect(acted.deltaFar).toBeCloseTo(1, 10);
    expect(acted.mcnemarP).toBe(1);
  });

  it("writes detail.ablation and the comparison table only for a paired run", async () => {
    const result = await suite({
      tasks: [task("T01")],
      config: config(ARMS),
      createAdapter: () => adapter([]).adapter,
    });
    const aggregate = buildAggregate(result, [task("T01")], {
      label: "ablation-test",
      attempts: 1,
      generatedOn: "2026-12-09",
      models: config(ARMS).models,
      configPath: "index/config/study1-v0.json",
    });
    expect(aggregate.runs).toHaveLength(2);
    expect(aggregate.runs.every((run) => run.detail.ablation !== undefined)).toBe(true);
    expect(aggregate.runs[0]?.detail.ablation?.armA).toBe("arm-a");
    expect(aggregate.runs[0]?.detail.ablation?.armB).toBe("arm-b");
    expect(summaryTable(aggregate)).toContain("McNemar p");
    const single = await suite({ tasks: [task("T01")] });
    const plain = buildAggregate(single, [task("T01")], {
      label: "plain",
      attempts: 1,
      generatedOn: "2026-12-09",
      models: config().models,
      configPath: "index/config/reference.json",
    });
    expect(plain.runs.every((run) => run.detail.ablation === undefined)).toBe(true);
    expect(summaryTable(plain)).not.toContain("McNemar");
  });
});

describe("study config", () => {
  it("pairs the three v0 models, 3 attempts, replay, cap 3.5 USD", () => {
    const run = loadRunConfig(join(INDEX_ROOT, "config", "study1-v0.json"));
    expect(run).toMatchObject({ label: "study1-v0", mode: "replay", budgetUsd: 3.5, attempts: 3 });
    expect(run.models).toHaveLength(6);
    const tote = run.models.filter((model) => model.variant === "tote");
    const promptOnly = run.models.filter((model) => model.variant === "prompt_only");
    expect(tote.map((model) => model.id)).toEqual([
      "claude-haiku-5-5",
      "gpt-6-luna",
      "gemini-3.5-flash-lite",
    ]);
    expect(promptOnly.map((model) => model.pair)).toEqual(tote.map((model) => model.id));
    for (const model of run.models) {
      expect(model.kind).toBe("provider");
      if (model.kind !== "provider") continue;
      expect(model.provider).toBe("openrouter");
      expect(run.prices[model.id]).toBeDefined();
    }
    const reference = loadRunConfig(join(INDEX_ROOT, "config", "reference.json"));
    expect(
      reference.models.every((model) => model.variant === "tote" && model.pair === undefined),
    ).toBe(true);
    expect(() =>
      parseRunConfig({
        label: "bad",
        mode: "replay",
        models: [{ id: "only", kind: "scripted", variant: "prompt_only" }],
      }),
    ).toThrow(IndexError);
  });

  it("refuses the paid config without --allow-spend and writes nothing", async () => {
    const root = scratchDir("study-cli");
    try {
      for (const dir of ["catalog", "tasks", "reference", "config"]) {
        cpSync(join(INDEX_ROOT, dir), join(root, dir), { recursive: true });
      }
      const err: string[] = [];
      const code = await main(
        ["run", "--config", join(root, "config", "study1-v0.json")],
        { stdout: { write: () => undefined }, stderr: { write: (text: string) => err.push(text) } },
        root,
        { env: {} },
      );
      expect(code).toBe(1);
      expect(err.join("")).toContain("spend_not_allowed");
      expect(existsSync(join(root, "results"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
