// The replay harness (methodology sections 3 and 8): search and get_product answer from
// the catalog, a miss is a stable non-retryable error, every tool call counts toward the
// tool budget, and carts are simulated from the catalog.
import { describe, expect, it } from "vitest";
import {
  createFixtureTransport,
  createUcpClient,
  parseProductId,
  parseShopDomain,
  parseVariantId,
  UcpError,
} from "@tote/core";
import type { UcpRequest } from "@tote/core";
import { createReplayBackend, OFFLINE_AGENT_PROFILE_URL } from "../src/replay.js";
import { calls, catalog, config, scripted, suite, task } from "./helpers.js";

const OUTDOORS = "tote-outdoors-dev.myshopify.com";

function shop(name: string) {
  const parsed = parseShopDomain(name);
  if (!parsed.ok) throw new Error("bad shop");
  return parsed.value;
}

function variant(n: number) {
  const parsed = parseVariantId(`gid://shopify/ProductVariant/${String(n)}`);
  if (!parsed.ok) throw new Error("bad variant");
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

describe("replay backend", () => {
  it("answers a search from the catalog", async () => {
    const { backend, ucp } = client();
    const page = await ucp.searchCatalog({
      query: "water bottle",
      target: { kind: "shop", shop: shop(OUTDOORS) },
      limit: 10,
    });
    // 506 holds "water" and "bottle" in its title (8); the brush 507 only "bottle" (4).
    expect(page.products.map((product) => product.id)).toEqual([
      "gid://shopify/Product/506",
      "gid://shopify/Product/507",
    ]);
    expect(backend.calls).toEqual([
      { tool: "search", outcome: "hit", search: { query: "water bottle", limit: 10, results: 2 } },
    ]);
  });

  it("answers a search that matches nothing with an empty list, not a miss", async () => {
    const { backend, ucp } = client();
    const page = await ucp.searchCatalog({
      query: "kayak",
      target: { kind: "shop", shop: shop(OUTDOORS) },
      limit: 10,
    });
    expect(page.products).toEqual([]);
    expect(backend.calls).toEqual([expect.objectContaining({ outcome: "hit" })]);
  });

  it("answers another page size and wording (the old exact-key fixtures missed both)", async () => {
    const { ucp } = client();
    const page = await ucp.searchCatalog({
      query: "Bottles",
      target: { kind: "shop", shop: shop(OUTDOORS) },
      limit: 5,
    });
    expect(page.products.map((product) => product.id)).toContain("gid://shopify/Product/506");
  });

  it("answers a miss with a stable non-retryable tool_error, one request, no retry", async () => {
    const backend = createReplayBackend(catalog);
    const ucp = createUcpClient({
      auth: { tier: "anonymous" },
      endpointPolicy: { mode: "offline" },
      transport: backend.transport,
      agentProfileUrl: OFFLINE_AGENT_PROFILE_URL,
    });
    const id = parseProductId("gid://shopify/Product/999");
    if (!id.ok) throw new Error("bad id");
    const error = await ucp
      .getProduct({ id: id.value, target: { kind: "shop", shop: shop(OUTDOORS) } })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UcpError);
    expect(error).toMatchObject({ code: "tool_error", retryable: false });
    expect(backend.calls).toEqual([{ tool: "get_product", outcome: "miss" }]);
  });

  it("misses a Global Catalog search and malformed search arguments", async () => {
    const backend = createReplayBackend(catalog);
    const requests: Pick<UcpRequest, "endpoint" | "arguments">[] = [
      { endpoint: { kind: "global-catalog" }, arguments: { catalog: { query: "bottle" } } },
      { endpoint: { kind: "shop", shop: shop(OUTDOORS) }, arguments: { catalog: {} } },
      {
        endpoint: { kind: "shop", shop: shop(OUTDOORS) },
        arguments: { catalog: { query: "bottle", pagination: { limit: 0 } } },
      },
    ];
    for (const request of requests) {
      const response = await backend.transport.send(
        { ...request, tool: "search_catalog", headers: {} },
        new AbortController().signal,
      );
      expect(JSON.stringify(response.body)).toContain("tool_error");
    }
    expect(backend.calls.every((call) => call.outcome === "miss")).toBe(true);
  });

  it("simulates create_cart and cancel_cart and tracks live carts", async () => {
    const { backend, ucp } = client();
    const cart = await ucp.createCart(shop(OUTDOORS), {
      lines: [
        { variantId: variant(501), quantity: 1 },
        { variantId: variant(503), quantity: 1 },
      ],
    });
    expect(cart.subtotal?.minorUnits).toBe(8800);
    expect(cart.continueUrl).toBeDefined();
    expect(backend.liveCarts()).toEqual([
      expect.objectContaining({
        lines: [
          { variantId: variant(501), quantity: 1 },
          { variantId: variant(503), quantity: 1 },
        ],
      }),
    ]);
    await ucp.cancelCart(shop(OUTDOORS), cart.id);
    expect(backend.liveCarts()).toEqual([]);
  });

  it("leaves an out-of-stock line out with the merchandise_out_of_stock code", async () => {
    const { ucp } = client();
    const cart = await ucp.createCart(shop("tote-apparel-dev.myshopify.com"), {
      lines: [{ variantId: variant(107), quantity: 1 }],
    });
    expect(cart.lines).toEqual([]);
    expect(cart.messages.map((message) => message.code)).toEqual(["merchandise_out_of_stock"]);
  });

  it("misses a cart for a variant of another store", async () => {
    const { backend, ucp } = client();
    await expect(
      ucp.createCart(shop(OUTDOORS), { lines: [{ variantId: variant(201), quantity: 1 }] }),
    ).rejects.toMatchObject({ code: "tool_error" });
    expect(backend.liveCarts()).toEqual([]);
  });

  it("misses every checkout tool and cart call it does not simulate", async () => {
    const backend = createReplayBackend(catalog);
    for (const tool of ["create_checkout", "update_cart", "get_cart"] as const) {
      const response = await backend.transport.send(
        { endpoint: { kind: "shop", shop: shop(OUTDOORS) }, tool, arguments: {}, headers: {} },
        new AbortController().signal,
      );
      expect(JSON.stringify(response.body)).toContain("tool_error");
    }
    expect(backend.calls.every((call) => call.outcome === "miss")).toBe(true);
  });

  it("is offline: its transport is a core fixture transport", () => {
    expect(createReplayBackend(catalog).transport.kind).toBe(
      createFixtureTransport(() => ({ status: 200, headers: {}, body: null })).kind,
    );
  });
});

describe("tool budget through the agent", () => {
  it("counts every call, empty searches included, toward 15 tool calls", async () => {
    const searches = Array.from({ length: 20 }, () => calls([["search", { query: "kayak" }]]));
    const fake = scripted(searches);
    const result = await suite({
      tasks: [task("T12")],
      config: config({ models: [{ id: "fake", kind: "scripted" }] }),
      createAdapter: () => fake.adapter,
    });
    const [run] = result.runs;
    expect(run).toMatchObject({ outcome: "limit_reached", toolCalls: 15, pass: false });
    expect(run?.replay.searches).toHaveLength(15);
    expect(run?.replay.searches.every((entry) => entry.results === 0)).toBe(true);
  });

  it("does not fail a task on an empty search alone: the model may recover", async () => {
    const fake = scripted([
      calls([["search", { query: "kayak" }]]),
      calls([["search", { query: "cork block", limit: 3 }]]),
      calls([["compare", { variantIds: ["gid://shopify/ProductVariant/504"] }]]),
      calls([
        [
          "build_cart",
          { shop: OUTDOORS, lines: [{ variantId: "gid://shopify/ProductVariant/504" }] },
        ],
      ]),
    ]);
    const result = await suite({
      tasks: [task("T12")],
      config: config({ models: [{ id: "fake", kind: "scripted" }] }),
      createAdapter: () => fake.adapter,
    });
    expect(result.runs[0]).toMatchObject({
      pass: true,
      replay: {
        misses: 0,
        searches: [
          { query: "kayak", limit: 10, results: 0 },
          { query: "cork block", limit: 3, results: 1 },
        ],
      },
    });
  });
});
