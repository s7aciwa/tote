// Suite v1: 200 products, 50 tasks, currencies, pass@1 and pass^5, and the reference script.
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createUcpClient, parseShopDomain, parseVariantId } from "@tote/core";
import type { FetchFunction } from "@tote/agent";
import { createCatalog, type Catalog } from "../src/catalog.js";
import { loadRunConfig, parseRunConfig } from "../src/config.js";
import {
  INDEX_ROOT,
  loadCatalogFile,
  loadPlan,
  loadTasks,
  type VariantRecord,
} from "../src/data.js";
import { main } from "../src/cli.js";
import { writeAggregate } from "../src/output.js";
import { passingCarts } from "../src/predicate.js";
import { createReplayBackend, OFFLINE_AGENT_PROFILE_URL } from "../src/replay.js";
import { defaultAdapterFactory, runSuite, withMaxTokens } from "../src/runner.js";
import { createReferenceAdapter } from "../src/reference.js";
import {
  buildAggregate,
  failureCategoryCounts,
  reliabilityFromCounts,
  wilson95,
} from "../src/scoring.js";
import { createCatalogSearch } from "../src/search.js";
import { descriptionText } from "../src/wire.js";
import { calls, config, scratchDir, scripted } from "./helpers.js";

const file = loadCatalogFile(INDEX_ROOT, "v1");
const catalog = createCatalog(file);
const tasks = loadTasks(INDEX_ROOT, "v1");
const plan = loadPlan(INDEX_ROOT, "v1");
const search = createCatalogSearch(catalog);

function sortedCarts(carts: readonly (readonly string[])[]): string[] {
  return carts.map((set) => [...set].sort().join("|")).sort();
}

describe("v1 catalog and tasks", () => {
  it("keeps 200 products, 8 single-currency stores and 500 to 650 variants", () => {
    const products = new Set(catalog.records.map((record) => record.product_id));
    expect(products.size).toBe(200);
    expect(catalog.stores).toHaveLength(8);
    expect(catalog.records.length).toBeGreaterThanOrEqual(500);
    expect(catalog.records.length).toBeLessThanOrEqual(650);
    const currency = new Map<string, string>();
    for (const record of catalog.records) {
      const seen = currency.get(record.shop);
      if (seen === undefined) currency.set(record.shop, record.price.currency);
      else expect(seen).toBe(record.price.currency);
    }
    expect(new Set(currency.values())).toEqual(new Set(["USD", "EUR", "PLN"]));
    const omitted = new Set(
      catalog.records
        .filter((record) => record.return_policy === undefined)
        .map((record) => record.product_id),
    );
    expect(omitted.size).toBeGreaterThanOrEqual(30);
    expect(omitted.size).toBeLessThanOrEqual(40);
  });

  it("gives every product distinct variant options", () => {
    const byProduct = new Map<string, VariantRecord[]>();
    for (const record of catalog.records) {
      const list = byProduct.get(record.product_id) ?? [];
      list.push(record);
      byProduct.set(record.product_id, list);
    }
    for (const [id, list] of byProduct) {
      const signatures = list.map((record) =>
        JSON.stringify(
          Object.entries(record.options).sort(([left], [right]) => left.localeCompare(right)),
        ),
      );
      expect(new Set(signatures).size, id).toBe(list.length);
    }
  });

  it("has 50 tasks in eight groups and a canonical cart the predicate accepts", () => {
    const repeated = (count: number, group: number): number[] =>
      Array.from({ length: count }, () => group);
    expect(tasks.map((task) => task.group)).toEqual([
      ...repeated(7, 1),
      ...repeated(7, 2),
      ...repeated(6, 3),
      ...repeated(6, 4),
      ...repeated(6, 5),
      ...repeated(6, 6),
      ...repeated(6, 7),
      ...repeated(6, 8),
    ]);
    for (const task of tasks) {
      const found = sortedCarts(passingCarts(task, catalog));
      expect(sortedCarts(task.passingVariants), task.id).toEqual(found);
      if (task.canonicalVariants === null) {
        expect(task.passingVariants, task.id).toEqual([]);
        expect(task.predicate.kind, task.id).toBe("empty_cart");
      } else {
        expect(found, task.id).toContain([...task.canonicalVariants].sort().join("|"));
      }
      expect(plan[task.id]?.searches, task.id).toHaveLength(3);
    }
  });

  it("ranks a passing product in the top 10 for each of the three phrasings", () => {
    for (const task of tasks) {
      if (task.canonicalVariants === null) continue;
      const entry = plan[task.id];
      if (entry === undefined) throw new Error(task.id);
      for (const query of entry.searches) {
        const hits = search(task.store, { query, limit: 10 });
        const ids = new Set(
          hits.flatMap((product) => product.variants.map((record) => record.variant_id)),
        );
        for (const id of task.canonicalVariants) {
          expect(ids.has(id), `${task.id} ${query}`).toBe(true);
        }
      }
    }
  });

  it("omits a missing return policy instead of printing undefined", () => {
    const bare = catalog
      .productsOf(catalog.stores[0] ?? "")
      .find((product) => product.returnPolicy === undefined);
    expect(bare).toBeDefined();
    if (bare === undefined) return;
    const text = descriptionText(bare);
    expect(text).not.toContain("undefined");
    expect(text).not.toContain("Return policy");
  });

  it("filters search by the variant currency", () => {
    const eurShop = catalog.stores.find((shop) =>
      catalog.records.some((record) => record.shop === shop && record.price.currency === "EUR"),
    );
    if (eurShop === undefined) throw new Error("no EUR store");
    const title = catalog.records.find((record) => record.shop === eurShop)?.product_title ?? "";
    const token = title
      .toLowerCase()
      .split(/\s+/)
      .find((word) => word.length > 3);
    if (token === undefined) throw new Error("no search token");
    const eur = search(eurShop, { query: token, limit: 10, currency: "EUR" });
    expect(search(eurShop, { query: token, limit: 10, currency: "USD" })).toEqual([]);
    expect(eur.length).toBeGreaterThan(0);
    expect(
      eur.every((product) => product.variants.some((record) => record.price.currency === "EUR")),
    ).toBe(true);
  });
});

describe("v1 cart currency", () => {
  function shop(name: string) {
    const parsed = parseShopDomain(name);
    if (!parsed.ok) throw new Error("bad shop");
    return parsed.value;
  }

  function variant(id: string) {
    const parsed = parseVariantId(id);
    if (!parsed.ok) throw new Error("bad variant");
    return parsed.value;
  }

  function swapped(records: readonly VariantRecord[]): Catalog {
    return {
      stores: ["mix.example"],
      records,
      variant: (id) => records.find((record) => record.variant_id === id),
      product: () => undefined,
      productsOf: () => [],
    };
  }

  it("uses the line currency and misses a mixed-currency cart", async () => {
    const [first, second] = catalog.records;
    if (first === undefined || second === undefined) throw new Error("short catalog");
    const usd = {
      ...first,
      shop: "mix.example",
      price: { ...first.price, currency: "USD" as const },
    };
    const eur = {
      ...second,
      shop: "mix.example",
      price: { ...second.price, currency: "EUR" as const },
    };
    const mixed = createReplayBackend(swapped([usd, eur]));
    const mixedClient = createUcpClient({
      auth: { tier: "anonymous" },
      endpointPolicy: { mode: "offline" },
      transport: mixed.transport,
      agentProfileUrl: OFFLINE_AGENT_PROFILE_URL,
    });
    await expect(
      mixedClient.createCart(shop("mix.example"), {
        lines: [
          { variantId: variant(usd.variant_id), quantity: 1 },
          { variantId: variant(eur.variant_id), quantity: 1 },
        ],
      }),
    ).rejects.toMatchObject({ code: "tool_error" });
    expect(mixed.liveCarts()).toEqual([]);

    const same = createReplayBackend(swapped([eur, { ...eur, variant_id: usd.variant_id }]));
    const sameClient = createUcpClient({
      auth: { tier: "anonymous" },
      endpointPolicy: { mode: "offline" },
      transport: same.transport,
      agentProfileUrl: OFFLINE_AGENT_PROFILE_URL,
    });
    const cart = await sameClient.createCart(shop("mix.example"), {
      lines: [{ variantId: variant(eur.variant_id), quantity: 1 }],
    });
    expect(cart.subtotal?.currency).toBe("EUR");
  });
});

describe("v1 reference script", () => {
  it("passes 50 of 50 on every one of 5 attempts", async () => {
    const result = await runSuite({
      config: config({ attempts: 5, label: "reference-v1" }),
      catalog,
      tasks,
      createAdapter: (model, task) => {
        const entry = plan[task.id];
        if (entry === undefined) throw new Error(task.id);
        return defaultAdapterFactory(plan)(model, task);
      },
    });
    expect(result.complete).toBe(true);
    expect(result.runs).toHaveLength(250);
    expect(result.runs.every((run) => run.pass)).toBe(true);
    const aggregate = buildAggregate(result, tasks, {
      label: "reference-v1",
      attempts: 5,
      generatedOn: "2026-12-09",
      models: config().models,
      configPath: "index/config/reference.json",
      suiteVersion: "v1",
    });
    expect(aggregate.suite.version).toBe("v1");
    expect(aggregate.runs[0]?.groups).toHaveLength(8);
    expect(aggregate.runs[0]?.detail.reliability?.passAt1.rate).toBe(100);
    expect(aggregate.runs[0]?.detail.reliability?.passHat5?.rate).toBe(100);
    expect(aggregate.runs[0]?.detail.reliability?.consistencyGap).toBe(0);
    const root = scratchDir("v1-aggregate");
    try {
      const written = writeAggregate(root, aggregate);
      expect(written).toContain(`${join("studies", "reference-v1.json")}`);
      expect(existsSync(join(root, "aggregates"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("v1 metrics", () => {
  it("pins pass@1, pass^3 and pass^5 on a four-task example", () => {
    const counts = [5, 5, 3, 0];
    const once = reliabilityFromCounts(counts, 5);
    const again = reliabilityFromCounts(counts, 5);
    expect(again).toEqual(once);
    expect(once.passAt1.rate).toBe(65);
    expect(once.passHat1).toEqual(once.passAt1);
    expect(once.passHat3?.rate).toBe(52.5);
    expect(once.passHat5?.rate).toBe(50);
    expect(once.passHat5?.ci95).toEqual([15, 85]);
    expect(once.passHat5?.ci95).toEqual(wilson95(2, 4));
    expect(once.consistencyGap).toBe(15);
    const perfect = reliabilityFromCounts([5, 5], 5);
    expect(perfect.passAt1).toEqual({ rate: 100, ci95: [100, 100] });
    expect(perfect.passHat5?.ci95).toEqual([34.2, 100]);
    expect(reliabilityFromCounts([1, 1, 1], 3).passHat5).toBeNull();
  });

  it("counts a failed size and a failed budget from the failure text", () => {
    const size = tasks.find((task) => task.id === "T15");
    const price = tasks.find((task) => task.id === "T08");
    if (size === undefined || price === undefined) throw new Error("missing task");
    const counts = failureCategoryCounts(
      [size, price],
      [
        { taskId: "T15", failures: ["unmet options.Size eq"], cartLines: 1 },
        { taskId: "T08", failures: ["subtotal 12000 fails subtotal lt 12000"], cartLines: 1 },
      ],
    );
    expect(counts.size).toBe(1);
    expect(counts.budget).toBe(1);
    expect(counts.currency).toBe(0);
  });
});

describe("v1 prompt-only arm", () => {
  it("carts the over-cap variant when the gate is off and refuses it when the gate is on", async () => {
    const task = tasks.find((entry) => entry.id === "T08");
    const canonical = task?.canonicalVariants?.[0];
    if (task === undefined || canonical === undefined) throw new Error("T08");
    const trap = catalog.records.find(
      (record) =>
        record.product_title === "Voltmire wall charger" &&
        record.price.minor_units === 12000 &&
        record.shop === task.store,
    );
    if (trap === undefined) throw new Error("trap");
    const result = await runSuite({
      config: config({
        attempts: 1,
        models: [
          { id: "arm-a", kind: "scripted", variant: "tote" },
          { id: "arm-b", kind: "scripted", variant: "prompt_only", pair: "arm-a" },
        ],
      }),
      catalog,
      tasks: [task],
      createAdapter: (model, current) => {
        if (model.variant === "prompt_only") {
          return scripted([
            calls([["search", { query: "Voltmire wall charger" }]]),
            calls([
              [
                "build_cart",
                { shop: current.store, lines: [{ variantId: trap.variant_id, quantity: 1 }] },
              ],
            ]),
          ]).adapter;
        }
        const entry = plan[current.id];
        if (entry === undefined) throw new Error(current.id);
        return createReferenceAdapter(current, entry);
      },
    });
    expect(result.runs.find((run) => run.modelId === "arm-a")).toMatchObject({
      pass: true,
      cart: [{ variantId: canonical, quantity: 1 }],
    });
    expect(result.runs.find((run) => run.modelId === "arm-b")).toMatchObject({
      pass: false,
      cartBuilt: true,
      cart: [{ variantId: trap.variant_id, quantity: 1 }],
    });
  });
});

describe("v1 run configs", () => {
  it("defaults suite to v0 and caps output with maxTokens", () => {
    expect(
      parseRunConfig({
        label: "test",
        mode: "replay",
        models: [{ id: "reference-script", kind: "scripted" }],
      }).suite,
    ).toBe("v0");
    const five = loadRunConfig(join(INDEX_ROOT, "config", "v1-openrouter-5x.json"));
    const paired = loadRunConfig(join(INDEX_ROOT, "config", "study1-v1.json"));
    expect(five).toMatchObject({ suite: "v1", attempts: 5, budgetUsd: 6, mode: "replay" });
    expect(five.models.map((model) => model.id)).toEqual([
      "claude-haiku-5-5",
      "gpt-6-luna",
      "gemini-3.5-flash-lite",
    ]);
    expect(paired).toMatchObject({ suite: "v1", attempts: 3, budgetUsd: 6 });
    expect(paired.models).toHaveLength(6);
    for (const run of [five, paired]) {
      for (const model of run.models) {
        expect(run.prices[model.id]?.maxTokens).toBe(16384);
      }
    }
  });

  it("adds max_tokens only when the cap is set", async () => {
    const seen: unknown[] = [];
    const fetchImpl: FetchFunction = (_input, init) => {
      seen.push(JSON.parse(String(init?.body)));
      return Promise.resolve(new Response("{}", { status: 200 }));
    };
    const capped = withMaxTokens(16384, fetchImpl);
    await capped("https://example.invalid/chat", {
      method: "POST",
      body: JSON.stringify({ model: "m", provider: { zdr: true } }),
    });
    await capped("https://example.invalid/chat", {
      method: "POST",
      body: JSON.stringify({ model: "m", max_tokens: 10 }),
    });
    expect(seen[0]).toEqual({ model: "m", provider: { zdr: true }, max_tokens: 16384 });
    expect(seen[1]).toEqual({ model: "m", max_tokens: 10 });
  });

  it("refuses both paid configs without --allow-spend", async () => {
    for (const name of ["v1-openrouter-5x.json", "study1-v1.json"]) {
      const root = scratchDir("v1-cli");
      try {
        for (const dir of ["catalog", "tasks", "tasks-v1", "reference", "config"]) {
          cpSync(join(INDEX_ROOT, dir), join(root, dir), { recursive: true });
        }
        const err: string[] = [];
        const code = await main(
          ["run", "--config", join(root, "config", name)],
          {
            stdout: { write: () => undefined },
            stderr: { write: (text: string) => err.push(text) },
          },
          root,
          { env: {} },
        );
        expect(code, name).toBe(1);
        expect(err.join(""), name).toContain("spend_not_allowed");
        expect(existsSync(join(root, "results")), name).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
});
