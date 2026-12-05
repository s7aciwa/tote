// End to end against fakes: natural-language request -> search -> compare -> build_cart ->
// HandoffRef. Search runs through a real core UcpClient (offline policy, FixtureTransport),
// so products are parsed by core's response parser. create_cart is a fake until T-04.
import { describe, expect, it, vi } from "vitest";
import { createHandoffVault } from "@tote/core";
import type { CartInput, ShopDomain } from "@tote/core";
import { fakeContinueUrl, fakeShopDomain, fakeUcpClient } from "@tote/core/testing";
import { createToteTools, runAgent } from "../src/index.js";
import {
  CART_REF,
  at,
  catalogBody,
  cartFrom,
  lastEnvelopes,
  modelText,
  money,
  offlineCatalogClient,
  runOptions,
  scriptedModel,
  type ScriptStep,
  wireVariant,
} from "./helpers.js";

const RUNNING = "example-running.myshopify.com";
const URL_TEXT = "https://example.invalid/continue/e2e-91b2";

const body = catalogBody([
  {
    id: "gid://shopify/p/7f3a2b8c1d9e",
    title: "Trail Runner Pro",
    description: { plain: "Lightweight trail running shoe." },
    variants: [
      wireVariant({ id: "1001", title: "Black / 10", amount: 8999, size: "10", domain: RUNNING }),
      wireVariant({ id: "1002", title: "Black / 9", amount: 8999, size: "9", domain: RUNNING }),
    ],
  },
  {
    id: "gid://shopify/p/8a1b2c3d4e5f",
    title: "Trail Runner Max",
    variants: [
      wireVariant({ id: "2001", title: "Blue / 10", amount: 12999, size: "10", domain: RUNNING }),
    ],
  },
]);

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((item) => (typeof item === "string" ? [item] : []))
    : [];
}

/** Model step 2: compare every variant the search returned. */
const compareAll: ScriptStep = (input) => {
  const candidates = at(lastEnvelopes(input)[0], "untrusted_data", "candidates");
  const ids: string[] = [];
  if (Array.isArray(candidates)) {
    for (const candidate of candidates) {
      const variants: unknown = at(candidate, "variants");
      if (!Array.isArray(variants)) continue;
      for (const v of variants) {
        const id = at(v, "variantId");
        if (typeof id === "string") ids.push(id);
      }
    }
  }
  return {
    type: "tool_calls",
    calls: [{ id: "c", name: "compare", input: { variantIds: ids } }],
    usage: { inputTokens: 300, outputTokens: 30 },
  };
};

/** Model step 3: cart the first variant Tote says satisfies every constraint. */
const cartBest: ScriptStep = (input) => {
  const results = at(lastEnvelopes(input)[0], "untrusted_data", "results");
  const list: readonly unknown[] = Array.isArray(results) ? results : [];
  const best = list.find((result) => at(result, "verdict") === "satisfies");
  const variantId = at(best, "variantId");
  const shop = at(best, "shop");
  return {
    type: "tool_calls",
    calls: [
      {
        id: "b",
        name: "build_cart",
        input: { shop, lines: [{ variantId, quantity: 1 }] },
      },
    ],
    usage: { inputTokens: 400, outputTokens: 40 },
  };
};

/** Model step 4: answer with the handoff reference. */
const answer: ScriptStep = (input) => {
  const handoff = at(lastEnvelopes(input)[0], "untrusted_data", "handoff");
  return {
    type: "final",
    text: `Trail Runner Pro, size 10, 89.99 USD. Handoff: ${typeof handoff === "string" ? handoff : ""}`,
    usage: { inputTokens: 500, outputTokens: 50 },
  };
};

describe("end to end against fakes", () => {
  it("turns a request into a cart and a HandoffRef, carting only what satisfies the constraints", async () => {
    const { client, requests } = offlineCatalogClient(body);
    const createCart = vi.fn((shop: ShopDomain, input: CartInput) =>
      Promise.resolve(
        cartFrom(shop, input, {
          continueUrl: fakeContinueUrl(URL_TEXT),
          total: money("89.99", "USD"),
        }),
      ),
    );
    const ucp = fakeUcpClient({
      searchCatalog: (query, options) => client.searchCatalog(query, options),
      createCart,
    });
    const vault = createHandoffVault();
    const tools = createToteTools({ ucp, vault });
    const search: ScriptStep = () => ({
      type: "tool_calls",
      calls: [{ id: "s", name: "search", input: { query: "trail running shoes" } }],
      usage: { inputTokens: 200, outputTokens: 20 },
    });
    const { model, inputs } = scriptedModel([search, compareAll, cartBest, answer]);
    const options = runOptions(model, tools, {
      task: { prompt: "I need trail running shoes in size 10 under 100.00 USD." },
    });

    const result = await runAgent(options);

    // Outcome and handoff.
    expect(result.outcome).toBe("handoff_ready");
    expect(result.handoffs).toHaveLength(1);
    const [ref] = result.handoffs;
    if (ref === undefined) throw new Error("no handoff");
    expect(result.answer).toContain(ref);
    expect(vault.resolve(ref)?.reveal()).toBe(URL_TEXT);

    // Constraints were extracted from the prompt and checked by Tote.
    const verdicts = Object.fromEntries(
      result.constraintResults.map((r) => [r.variantId ?? "", r.verdict]),
    );
    expect(verdicts).toEqual({
      "gid://shopify/ProductVariant/1001": "satisfies",
      "gid://shopify/ProductVariant/1002": "violates",
      "gid://shopify/ProductVariant/2001": "violates",
    });

    // Exactly the satisfying variant went into one cart at the seller's shop.
    expect(createCart).toHaveBeenCalledTimes(1);
    expect(createCart.mock.calls[0]?.[0]).toBe(fakeShopDomain(RUNNING));
    expect(createCart.mock.calls[0]?.[1]).toEqual({
      lines: [{ variantId: "gid://shopify/ProductVariant/1001", quantity: 1 }],
    });
    const cartRef = result.carts[0]?.cartRef;
    expect(cartRef).toMatch(CART_REF);
    expect(result.carts).toEqual([
      {
        cartRef,
        shop: RUNNING,
        lineCount: 1,
        total: money("89.99", "USD"),
        hasHandoff: true,
      },
    ]);

    // One catalog request, through core's policy and fixture transport.
    expect(requests).toHaveLength(1);
    expect(requests[0]?.tool).toBe("search_catalog");

    // Metrics and events.
    expect(result).toMatchObject({
      steps: 4,
      usage: { inputTokens: 1400, outputTokens: 140 },
      constraintOverrides: 0,
      overrideAttempts: 0,
    });
    expect(options.events.map((event) => event.type)).toEqual([
      "step",
      "tool_call",
      "step",
      "tool_call",
      "step",
      "handoff",
      "tool_call",
      "step",
    ]);
    expect(
      strings(options.events.flatMap((e) => (e.type === "tool_call" ? [e.name] : []))),
    ).toEqual(["search", "compare", "build_cart"]);

    // The URL never reached the model or an observer.
    expect(modelText(inputs)).not.toContain("e2e-91b2");
    expect(JSON.stringify(options.events)).not.toContain("e2e-91b2");
    expect(JSON.stringify(result)).not.toContain("e2e-91b2");

    // The model got an opaque CartRef, never the cart id.
    expect(modelText(inputs)).not.toContain("c1-test");
    expect(modelText(inputs)).toContain(cartRef);
    expect(JSON.stringify(result)).not.toContain("c1-test");
  });
});
