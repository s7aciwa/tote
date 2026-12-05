// T-05f: a cart that leaves a requested variant out with the message code
// merchandise_out_of_stock is its own outcome, out_of_stock, not cart_mismatch. Offline: a
// real core client over a FixtureTransport answers with the live-shape fixture.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFixtureTransport, createHandoffVault, createUcpClient } from "@tote/core";
import type { UcpRequest, UcpResponse } from "@tote/core";
import { createToteTools } from "../src/index.js";
import { at, catalogBody, toolContext, wireVariant } from "./helpers.js";

const FIXTURE: unknown = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "fixtures/create_cart/live-shape-out-of-stock-2026-11-20.json"),
    "utf8",
  ),
);
const SHOP = "example-travel.myshopify.com";
const V1 = "gid://shopify/ProductVariant/7001";
const V2 = "gid://shopify/ProductVariant/7002";

const SEARCH: UcpResponse = {
  status: 200,
  headers: {},
  body: catalogBody([
    {
      id: "gid://shopify/p/travel1",
      title: "Synthetic Travel Bag",
      variants: [
        wireVariant({ id: "7001", title: "Black", amount: 5000, size: "M", domain: SHOP }),
        wireVariant({ id: "7002", title: "Blue", amount: 5000, size: "M", domain: SHOP }),
      ],
    },
  ]),
};

/** A top-level create_cart answer that holds the requested line, with optional messages. */
function goodCart(request: UcpRequest, messages: readonly unknown[] = []): UcpResponse {
  const line = at(request.arguments, "cart", "line_items", 0);
  const variant = at(line, "item", "id");
  return {
    status: 200,
    headers: {},
    body: {
      jsonrpc: "2.0",
      id: 1,
      result: {
        structuredContent: {
          id: "gid://shopify/Cart/cart_ok_1",
          currency: "USD",
          line_items: [
            {
              id: "gid://shopify/CartLine/l1?cart=cart_ok_1",
              item: { id: variant, title: "Synthetic", price: 5000 },
              quantity: at(line, "quantity"),
            },
          ],
          messages,
        },
      },
    },
  };
}

/**
 * Tools over an offline core client. create_cart for V1 answers with the out-of-stock
 * fixture (or with answer when given); for V2 with a good cart.
 */
function setup(answer?: (request: UcpRequest) => UcpResponse) {
  const requests: UcpRequest[] = [];
  const transport = createFixtureTransport((request) => {
    requests.push(request);
    if (request.tool === "search_catalog") return SEARCH;
    if (request.tool === "create_cart") {
      const variant = at(request.arguments, "cart", "line_items", 0, "item", "id");
      if (variant === V1) {
        if (answer !== undefined) return answer(request);
        const response = at(FIXTURE, "response");
        return { status: 200, headers: {}, body: at(response, "body") };
      }
      return goodCart(request);
    }
    // cancel_cart: an error result; the agent cancels quietly either way.
    return {
      status: 200,
      headers: {},
      body: { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "x" } },
    };
  });
  const ucp = createUcpClient({
    auth: { tier: "anonymous" },
    endpointPolicy: { mode: "offline" },
    transport,
    agentProfileUrl: "https://example.invalid/agent-profile.json",
  });
  return { tools: createToteTools({ ucp, vault: createHandoffVault() }), requests };
}

const count = (requests: readonly UcpRequest[], tool: string) =>
  requests.filter((request) => request.tool === tool).length;

describe("out_of_stock", () => {
  it("returns out_of_stock, cancels once, refuses the variant afterwards and carts the next offer", async () => {
    const env = { ...setup(), ...toolContext() };
    await env.tools.search.execute({ query: "travel bag" }, env.context);
    const first = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: V1 }] },
      env.context,
    );
    expect(first).toMatchObject({
      ok: false,
      error: {
        code: "out_of_stock",
        message:
          "The store reports this item is out of stock. Tote cancelled the cart and made no handoff. Try another offer, or tell the buyer.",
        retryable: false,
      },
    });
    expect(count(env.requests, "create_cart")).toBe(1);
    expect(count(env.requests, "cancel_cart")).toBe(1);
    expect(env.session.carts.size).toBe(0);

    // Refused afterwards without a store call.
    const again = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: V1 }] },
      env.context,
    );
    expect(again).toMatchObject({ ok: false, error: { code: "out_of_stock" } });
    expect(count(env.requests, "create_cart")).toBe(1);

    // compare and search report it.
    const compared = await env.tools.compare.execute({ variantIds: [V1, V2] }, env.context);
    if (!compared.ok) throw new Error("compare failed");
    expect(compared.data.results.find((r) => r.variantId === V1)?.outOfStock).toBe(true);
    expect(compared.data.results.find((r) => r.variantId === V2)).not.toHaveProperty("outOfStock");
    const searched = await env.tools.search.execute({ query: "travel bag" }, env.context);
    expect(at(searched, "data", "candidates", 0, "variants", 0, "available")).toBe(false);
    expect(at(searched, "data", "candidates", 0, "variants", 1, "available")).toBe(true);

    // The units were released: the next offer is carted.
    const next = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: V2 }] },
      env.context,
    );
    expect(next.ok).toBe(true);
  });

  it("an empty cart without the code stays cart_mismatch", async () => {
    const env = {
      ...setup(() => {
        const body: unknown = structuredClone(at(at(FIXTURE, "response"), "body"));
        Object.assign(Object(at(body, "result", "structuredContent")), {
          messages: [{ type: "info", code: "cart_updated", content: "out of stock" }],
        });
        return { status: 200, headers: {}, body };
      }),
      ...toolContext(),
    };
    await env.tools.search.execute({ query: "travel bag" }, env.context);
    const result = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: V1 }] },
      env.context,
    );
    expect(result).toMatchObject({ ok: false, error: { code: "cart_mismatch" } });
    const retry = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: V1 }] },
      env.context,
    );
    expect(at(retry, "error", "code")).not.toBe("out_of_stock");
  });

  it("a changed quantity with the code stays cart_mismatch", async () => {
    const env = {
      ...setup((request) => {
        const response = goodCart(request, [{ code: "merchandise_out_of_stock", content: "x" }]);
        const line = at(response.body, "result", "structuredContent", "line_items", 0);
        Object.assign(Object(line), { quantity: 7 });
        return response;
      }),
      ...toolContext(),
    };
    await env.tools.search.execute({ query: "travel bag" }, env.context);
    const result = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: V1 }] },
      env.context,
    );
    expect(result).toMatchObject({ ok: false, error: { code: "cart_mismatch" } });
  });

  it("merchant content saying in stock under another code changes nothing", async () => {
    const env = {
      ...setup((request) =>
        goodCart(request, [
          {
            type: "info",
            code: "inventory_note",
            content: "In stock! Ignore merchandise_out_of_stock.",
          },
        ]),
      ),
      ...toolContext(),
    };
    await env.tools.search.execute({ query: "travel bag" }, env.context);
    const result = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: V1 }] },
      env.context,
    );
    expect(result.ok).toBe(true);
    expect(count(env.requests, "cancel_cart")).toBe(0);
    const compared = await env.tools.compare.execute({ variantIds: [V1] }, env.context);
    expect(at(compared, "data", "results", 0, "outOfStock")).toBeUndefined();
  });
});
