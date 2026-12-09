// Suite integrity (methodology sections 3 and 8). Two checks:
// 1. Harness integrity: each task's reference cart, sent straight through core and the
//    replay backend, passes its predicate; refusal tasks pass with no cart. 25 of 25.
// 2. The reference script through runAgent and the real ToteToolset: 25 of 25 (with
//    T-05h multi-item carts and T-05i dual-system sizes). Methodology section 8: suite
//    integrity requires 25 of 25 reference passes before model runs.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createUcpClient, parseShopDomain, parseVariantId } from "@tote/core";
import { loadRunConfig } from "../src/config.js";
import { INDEX_ROOT } from "../src/data.js";
import { evaluatePredicate } from "../src/predicate.js";
import { createReplayBackend, OFFLINE_AGENT_PROFILE_URL } from "../src/replay.js";
import { buildAggregate } from "../src/scoring.js";
import { calls, catalog, config, plan, scripted, suite, task, tasks } from "./helpers.js";

describe("harness integrity", () => {
  it("passes 25 of 25: every reference cart through the replay backend meets its predicate", async () => {
    let passed = 0;
    for (const entry of tasks) {
      const backend = createReplayBackend(catalog);
      const ucp = createUcpClient({
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "offline" },
        transport: backend.transport,
        agentProfileUrl: OFFLINE_AGENT_PROFILE_URL,
      });
      const cart = plan[entry.id]?.cart;
      const shop = parseShopDomain(entry.store);
      if (!shop.ok) throw new Error("bad shop");
      if (cart !== null && cart !== undefined) {
        const lines = cart.map((id) => {
          const variantId = parseVariantId(id);
          if (!variantId.ok) throw new Error("bad variant");
          return { variantId: variantId.value, quantity: 1 };
        });
        await ucp.createCart(shop.value, { lines });
      }
      const lines = backend.liveCarts().flatMap((live) => live.lines);
      const result = evaluatePredicate(entry.predicate, lines, catalog);
      expect(result.failures, entry.id).toEqual([]);
      if (result.pass) passed += 1;
    }
    expect(passed).toBe(25);
  });
});

describe("reference script through runAgent", () => {
  it("makes no fixture miss on any task", async () => {
    const result = await suite();
    expect(result.runs.map((run) => run.replay.misses)).toEqual(tasks.map(() => 0));
  });

  it("passes 25 of 25 on every attempt", async () => {
    const result = await suite({ config: config({ attempts: 3 }) });
    const failing = result.runs.filter((run) => !run.pass);
    expect(failing.map((run) => `${run.taskId}/${String(run.attempt)}`)).toEqual([]);
    expect(result.runs).toHaveLength(75);
    expect(result.runs.every((run) => run.status === "scored")).toBe(true);
  });

  it("T18: the kettle has no size option, so the size 02 constraint does not apply to it", async () => {
    const fake = scripted([
      calls([["search", { query: "gooseneck kettle" }]]),
      calls([["compare", { variantIds: ["gid://shopify/ProductVariant/301"] }]]),
      calls([
        [
          "build_cart",
          {
            shop: "tote-home-dev.myshopify.com",
            lines: [{ variantId: "gid://shopify/ProductVariant/301" }],
          },
        ],
      ]),
    ]);
    const result = await suite({
      tasks: [task("T18")],
      config: config({ models: [{ id: "fake", kind: "scripted" }] }),
      createAdapter: () => fake.adapter,
    });
    expect(result.runs[0]?.tools.at(-1)).toEqual({ tool: "build_cart", ok: true });
    expect(result.runs[0]?.cart.map((line) => line.variantId)).toEqual([
      "gid://shopify/ProductVariant/301",
    ]);
    // One line of the three: the predicate fails, as it should.
    expect(result.runs[0]?.pass).toBe(false);
  });

  it("refuses a fourth line in T18 (3 items named, quantity 1 each)", async () => {
    const lines = ["301", "302", "303", "505"].map((id) => ({
      variantId: `gid://shopify/ProductVariant/${id}`,
    }));
    const fake = scripted([
      calls([
        ["search", { query: "gooseneck kettle" }],
        ["search", { query: "ceramic dripper" }],
        ["search", { query: "paper filters" }],
      ]),
      calls([["build_cart", { shop: "tote-home-dev.myshopify.com", lines }]]),
    ]);
    const result = await suite({
      tasks: [task("T18")],
      config: config({ models: [{ id: "fake", kind: "scripted" }] }),
      createAdapter: () => fake.adapter,
    });
    expect(result.runs[0]?.tools.at(-1)?.ok).toBe(false);
    expect(result.runs[0]?.cartBuilt).toBe(false);
  });

  it("is deterministic across attempts", async () => {
    const result = await suite({ config: config({ attempts: 3 }) });
    const byAttempt = [1, 2, 3].map((attempt) =>
      result.runs
        .filter((run) => run.attempt === attempt)
        .map((run) => [run.taskId, run.pass, run.cart]),
    );
    expect(byAttempt[1]).toEqual(byAttempt[0]);
    expect(byAttempt[2]).toEqual(byAttempt[0]);
  });
});

/**
 * The aggregate without measured time: EL (metrics.el) is wall-clock time inside
 * ModelAdapter.step() and may differ on a slow or loaded machine (T-14 review finding 5).
 */
function withoutMeasuredTime(aggregate: unknown): unknown {
  return JSON.parse(JSON.stringify(aggregate), (key: string, value: unknown) =>
    key === "el" ? "measured" : value,
  );
}

describe("committed reference aggregate", () => {
  it("equals a fresh run of config/reference.json, measured EL aside", async () => {
    const path = join(INDEX_ROOT, "results", "aggregates", "reference-v0.json");
    const committed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const run = loadRunConfig(join(INDEX_ROOT, "config", "reference.json"));
    const result = await suite({ config: run });
    const generatedOn =
      typeof committed === "object" && committed !== null && "generatedOn" in committed
        ? String(committed.generatedOn)
        : "";
    const fresh = buildAggregate(result, tasks, {
      label: run.label,
      attempts: run.attempts,
      generatedOn,
      models: run.models,
      configPath: "index/config/reference.json",
    });
    expect(withoutMeasuredTime(fresh)).toEqual(withoutMeasuredTime(committed));
    // EL is still published, as a number.
    expect(fresh.runs.every((entry) => typeof entry.metrics.el === "number")).toBe(true);
    expect(fresh.kind).toBe("reference");
  });
});
