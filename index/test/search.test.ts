// The deterministic catalog search of the replay backend (T-14f, methodology sections 3
// and 8): varied phrasings of every task find its products on the first page, the ranking
// is documented and stable, price filters, currency and limit are honored, and calls the
// backend does not serve are still misses. No network: core fixture transport only.
import { describe, expect, it } from "vitest";
import { createUcpClient, parseMoney, parseProductId, parseShopDomain, UcpError } from "@tote/core";
import { createReplayBackend, OFFLINE_AGENT_PROFILE_URL } from "../src/replay.js";
import { createCatalogSearch, parseSearchRequest, tokenize } from "../src/search.js";
import { catalog, plan, task, tasks } from "./helpers.js";

const P = (n: number): string => `gid://shopify/Product/${String(n)}`;

function shop(name: string) {
  const parsed = parseShopDomain(name);
  if (!parsed.ok) throw new Error("bad shop");
  return parsed.value;
}

function client() {
  const backend = createReplayBackend(catalog);
  const ucp = createUcpClient({
    auth: { tier: "anonymous" },
    endpointPolicy: { mode: "offline" },
    transport: backend.transport,
    agentProfileUrl: OFFLINE_AGENT_PROFILE_URL,
  });
  return { backend, ucp };
}

async function ids(store: string, query: string, limit?: number): Promise<string[]> {
  const { ucp } = client();
  const page = await ucp.searchCatalog({
    query,
    target: { kind: "shop", shop: shop(store) },
    ...(limit !== undefined ? { limit } : {}),
  });
  return page.products.map((product) => product.id);
}

/**
 * Phrasings per task: one or two words, title words used as synonyms (parka for a down
 * jacket, runner for a shoe), singular and plural, other casing, and page sizes 3 to 50.
 * Each names the products the task needs (the reference plan's get_product ids).
 */
const PHRASINGS: Readonly<Record<string, readonly (readonly [string, number])[]>> = {
  T01: [
    ["running shoes", 3],
    ["Road Running Shoe", 5],
    ["shoes", 10],
    ["runner shoe navy", 50],
  ],
  T02: [
    ["crewneck", 3],
    ["organic cotton t-shirt", 5],
    ["Cotton Crewnecks", 10],
    ["tee black", 5],
  ],
  T03: [
    ["charger", 3],
    ["GaN chargers", 5],
    ["wall charger", 10],
    ["65W charger", 3],
  ],
  T04: [
    ["kettle", 3],
    ["Kettles", 5],
    ["gooseneck", 10],
    ["stainless steel kettle", 3],
  ],
  T05: [
    ["sunscreen", 3],
    ["SPF 50 sunscreens", 5],
    ["mineral lotion", 10],
    ["Sunscreen", 50],
  ],
  T06: [
    ["jacket", 5],
    ["winter jackets", 10],
    ["synthetic jacket", 3],
    ["coat jacket", 50],
  ],
  T07: [
    ["trail shoes", 3],
    ["running socks", 5],
    ["sock", 10],
    ["Trail Running Shoe", 5],
  ],
  T08: [
    ["65W GaN charger", 3],
    ["dual charger", 5],
    ["chargers", 10],
    ["usb-c charger", 5],
  ],
  T09: [
    ["dripper", 3],
    ["pour-over dripper", 5],
    ["pour over", 10],
    ["paper filter", 3],
  ],
  T10: [
    ["headphones", 3],
    ["wireless headphone", 5],
    ["ANC headphones", 10],
    ["noise canceling headphones", 3],
  ],
  T11: [
    ["beanie", 3],
    ["merino beanies", 5],
    ["wool hat", 10],
    ["Merino Wool", 50],
  ],
  T12: [
    ["yoga block", 3],
    ["cork", 5],
    ["blocks", 10],
    ["cork yoga blocks", 3],
  ],
  T13: [
    ["watch band", 3],
    ["silicone band", 5],
    ["watch strap", 10],
    ["20mm band", 3],
  ],
  T14: [
    ["trail running shoes", 3],
    ["trail runner", 5],
    ["running shoe", 10],
    ["Trail Shoes", 50],
  ],
  T15: [
    ["water bottle", 3],
    ["bottle", 5],
    ["32oz bottles", 10],
    ["insulated bottle", 3],
  ],
  T16: [
    ["exercise mat", 3],
    ["yoga mat", 5],
    ["resistance bands", 10],
    ["mat", 3],
  ],
  T17: [
    ["usb-c cable", 3],
    ["USB C cable", 5],
    ["braided cables", 10],
    ["gan charger", 3],
  ],
  T18: [
    ["kettle", 3],
    ["ceramic dripper", 5],
    ["paper filters", 10],
    ["gooseneck kettle", 3],
  ],
  T19: [
    ["water bottle", 3],
    ["bottle brush", 5],
    ["cleaning brushes", 10],
    ["brush", 3],
  ],
  T20: [
    ["vegan trail runner", 3],
    ["vegan shoes", 5],
    ["mesh running shoes", 10],
    ["trail runners", 5],
  ],
  T21: [
    ["insulated jacket", 3],
    ["winter jackets", 5],
    ["jacket", 10],
    ["insulated winter jacket", 3],
  ],
  T22: [
    ["mechanical keyboard", 3],
    ["keyboard", 5],
    ["compact keyboard white", 10],
    ["Keyboards", 3],
  ],
  T23: [
    ["down jacket", 3],
    ["parka", 5],
    ["down parka", 10],
    ["goose down", 3],
  ],
  T24: [
    ["road running shoes", 3],
    ["running shoe", 5],
    ["Road Shoes", 10],
    ["shoes", 50],
  ],
  T25: [
    ["gan charger", 3],
    ["100W charger", 5],
    ["wall chargers", 10],
    ["pro charger", 3],
  ],
};

describe("varied phrasings find each task's products on the first page", () => {
  it("covers all 25 tasks", () => {
    expect(Object.keys(PHRASINGS)).toEqual(tasks.map((entry) => entry.id));
  });

  for (const [taskId, phrasings] of Object.entries(PHRASINGS)) {
    it(`${taskId}`, async () => {
      const { store } = task(taskId);
      const needed = plan[taskId]?.getProducts ?? [];
      expect(needed.length).toBeGreaterThan(0);
      for (const [query, limit] of phrasings) {
        const found = await ids(store, query, limit);
        expect(found.length).toBeLessThanOrEqual(limit);
        // A multi-item task needs each product from one of its phrasings, not all from each.
        expect({ query, hit: needed.some((id) => found.includes(id)) }).toEqual({
          query,
          hit: true,
        });
      }
      for (const id of needed) {
        const hit = await Promise.all(phrasings.map(([query, limit]) => ids(store, query, limit)));
        expect({ id, found: hit.some((list) => list.includes(id)) }).toEqual({ id, found: true });
      }
    });
  }
});

describe("search rule", () => {
  const search = createCatalogSearch(catalog);
  const APPAREL = "tote-apparel-dev.myshopify.com";
  const TECH = "tote-tech-dev.myshopify.com";

  it("tokenizes case-insensitively, joins hyphenated words and drops plural endings", () => {
    expect(tokenize("USB-C Cables")).toEqual(["usb", "c", "usbc", "cable"]);
    expect(tokenize("Brushes Batteries Glasses Boxes Shoes")).toEqual([
      "brush",
      "battery",
      "glass",
      "box",
      "shoe",
    ]);
    expect(tokenize("Gas bus 32oz")).toEqual(["gas", "bus", "32oz"]);
  });

  it("ranks by score, then product id: title 4, product type 3, ties by id", () => {
    // 105: "down" in its title (4) and "jacket" as its product type (3) = 7.
    // 103, 106, 107: "jacket" in the title (4) only, tied, so by product id.
    expect(search(APPAREL, { query: "down jacket", limit: 10 }).map((p) => p.id)).toEqual([
      P(105),
      P(103),
      P(106),
      P(107),
    ]);
    // 105: "down" and "parka" in its title, "jacket" as its type (11); 103: "jacket" (4).
    expect(search(APPAREL, { query: "down parka jacket", limit: 2 }).map((p) => p.id)).toEqual([
      P(105),
      P(103),
    ]);
  });

  it("matches the product type: one plain category per product (T-14g)", () => {
    const OUTDOORS = "tote-outdoors-dev.myshopify.com";
    const found = (shop: string, query: string): string[] =>
      search(shop, { query, limit: 10 }).map((p) => p.id);
    for (const query of ["t-shirt", "T-Shirts", "shirt"]) {
      expect(found(APPAREL, query)).toEqual([P(102)]);
    }
    expect(found(APPAREL, "sneakers")).toEqual([P(101)]);
    expect(found(OUTDOORS, "sneaker")).toEqual([P(501), P(508), P(509)]);
    expect(found(APPAREL, "hats")).toEqual([P(104)]);
    expect(found(TECH, "headphones")).toEqual([P(203), P(204)]);
    // Generic rules only: no synonym list, so a word in no field still finds nothing.
    expect(found(APPAREL, "tee")).toEqual([]);
    expect(found(TECH, "earbuds")).toEqual([]);
  });

  it("is deterministic: the same request gives the same order every time", () => {
    const first = search(TECH, { query: "usb-c", limit: 50 }).map((p) => p.id);
    for (let i = 0; i < 5; i += 1) {
      expect(search(TECH, { query: "usb-c", limit: 50 }).map((p) => p.id)).toEqual(first);
    }
  });

  it("returns nothing for stop words only or a word no product holds", () => {
    expect(search(TECH, { query: "the and of", limit: 10 })).toEqual([]);
    expect(search(TECH, { query: "kayak", limit: 10 })).toEqual([]);
  });

  it("searches one store only", () => {
    expect(search(TECH, { query: "kettle", limit: 10 })).toEqual([]);
  });

  it("honors price min and max in minor units on any variant", () => {
    const all = search(TECH, { query: "charger", limit: 10 }).map((p) => p.id);
    expect(all).toEqual([P(201), P(202)]);
    const cheap = search(TECH, { query: "charger", limit: 10, priceMax: 4999 });
    expect(cheap.map((p) => p.id)).toEqual([P(201)]);
    const dear = search(TECH, { query: "charger", limit: 10, priceMin: 5000 });
    expect(dear.map((p) => p.id)).toEqual([P(202)]);
  });

  it("returns nothing for a currency the catalog has no prices in, or a cursor", () => {
    expect(search(TECH, { query: "charger", limit: 10, currency: "EUR" })).toEqual([]);
    expect(search(TECH, { query: "charger", limit: 10, currency: "USD" })).toHaveLength(2);
    expect(search(TECH, { query: "charger", limit: 10, cursor: "abc" })).toEqual([]);
  });

  it("reads query, limit, price filter and currency from core's arguments", () => {
    expect(
      parseSearchRequest({
        catalog: {
          query: "kettle",
          filters: { price: { max: 4999 } },
          context: { currency: "USD" },
          pagination: { limit: 5 },
        },
        meta: { "idempotency-key": "x" },
      }),
    ).toEqual({ query: "kettle", limit: 5, priceMax: 4999, currency: "USD" });
    expect(parseSearchRequest({ catalog: { query: "kettle" } })).toEqual({
      query: "kettle",
      limit: 10,
    });
    expect(parseSearchRequest({ catalog: { query: "kettle", pagination: { limit: 51 } } })).toBe(
      undefined,
    );
    expect(parseSearchRequest({ catalog: { query: "" } })).toBe(undefined);
  });
});

describe("through core", () => {
  const TECH = "tote-tech-dev.myshopify.com";

  it("honors the page size core sends (1 to 50)", async () => {
    expect(await ids(TECH, "usb-c", 1)).toHaveLength(1);
    expect((await ids(TECH, "usb-c", 50)).length).toBeGreaterThan(1);
  });

  it("applies the price filter core builds from priceMax", async () => {
    const max = parseMoney({ amount: "49.99", currency: "USD" });
    if (!max.ok) throw new Error("bad money");
    const { ucp } = client();
    const page = await ucp.searchCatalog({
      query: "charger",
      target: { kind: "shop", shop: shop(TECH) },
      limit: 10,
      priceMax: max.value,
    });
    expect(page.products.map((product) => product.id)).toEqual([P(201)]);
  });

  it("records each search's query, limit and result count", async () => {
    const { backend, ucp } = client();
    await ucp.searchCatalog({
      query: "kettle",
      target: { kind: "shop", shop: shop(TECH) },
      limit: 5,
    });
    expect(backend.calls).toEqual([
      { tool: "search", outcome: "hit", search: { query: "kettle", limit: 5, results: 0 } },
    ]);
  });

  it("answers get_product for every catalog product of the store, and misses other ids", async () => {
    const { ucp } = client();
    for (const store of catalog.stores) {
      for (const product of catalog.productsOf(store)) {
        const id = parseProductId(product.id);
        if (!id.ok) throw new Error("bad id");
        const got = await ucp.getProduct({
          id: id.value,
          target: { kind: "shop", shop: shop(store) },
        });
        expect(got.id).toBe(product.id);
        expect(got.variants).toHaveLength(product.variants.length);
      }
    }
    const missing = parseProductId(P(999));
    const elsewhere = parseProductId(P(301));
    if (!missing.ok || !elsewhere.ok) throw new Error("bad id");
    for (const id of [missing.value, elsewhere.value]) {
      const error = await ucp
        .getProduct({ id, target: { kind: "shop", shop: shop(TECH) } })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(UcpError);
      expect(error).toMatchObject({ code: "tool_error", retryable: false });
    }
  });

  it("filters get_product variants by every selected option", async () => {
    const { ucp } = client();
    const id = parseProductId(P(102));
    if (!id.ok) throw new Error("bad id");
    const product = await ucp.getProduct({
      id: id.value,
      target: { kind: "shop", shop: shop("tote-apparel-dev.myshopify.com") },
      selections: [
        { name: "Size", value: "L" },
        { name: "Color", value: "Black" },
      ],
    });
    expect(product.variants.length).toBeGreaterThan(0);
    const record = catalog.variant(product.variants[0]?.id ?? "");
    expect(record?.options).toMatchObject({ Size: "L", Color: "Black" });
  });
});
