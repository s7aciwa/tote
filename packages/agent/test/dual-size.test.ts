// T-05i: dual-system size values ("US 10.5 / EU 44.5"), "US Men's size N" in the prompt, and
// one variant per product in a request for several items (T-05h review item 2).
import { describe, expect, it, vi } from "vitest";
import { createHandoffVault } from "@tote/core";
import type { CartInput, Product, ShopDomain } from "@tote/core";
import { fakeCartId, fakeUcpClient, fakeUntrustedText } from "@tote/core/testing";
import {
  checkConstraints,
  createToteTools,
  extractConstraints,
  runAgent,
  type Constraint,
  type ConstraintStatus,
  type SizeSystem,
} from "../src/index.js";
import {
  calls,
  cartFrom,
  final,
  modelText,
  OTHER_SHOP,
  product,
  runOptions,
  scriptedModel,
  SHOP,
  toolContext,
  variant,
} from "./helpers.js";

/** A one-variant product with these options (name, value). */
function withOptions(options: readonly (readonly [string, string])[], id = "950"): Product {
  const base = variant({ id, shop: SHOP });
  return product({
    id,
    variants: [
      {
        ...base,
        options: options.map(([name, value]) => ({
          name: fakeUntrustedText(name),
          value: fakeUntrustedText(value),
        })),
      },
    ],
  });
}

function sizeOf(prompt: string): Constraint | undefined {
  return extractConstraints({ prompt }).constraints.find(
    (constraint) => constraint.kind === "variant_option",
  );
}

describe("extractConstraints: US Men's size N (T-05i)", () => {
  const read: readonly [string, string, SizeSystem][] = [
    [
      "Find trail running shoes in US Men's size 10.5, quantity 1 and nothing else, and add them to my cart.",
      "10.5",
      "US",
    ],
    ["US Women's size 8 sneakers", "8", "US"],
    ["UK Mens size 9 boots", "9", "UK"],
    ["EU men’s size 44 trainers", "44", "EU"],
    ["UK Ladies' size 6 flats", "6", "UK"],
    ["US Men's Size: 10,5 runners", "10.5", "US"],
  ];
  for (const [prompt, value, system] of read) {
    it(`reads "${prompt}" as ${system} ${value}`, () => {
      expect(sizeOf(prompt)).toEqual({ kind: "variant_option", name: "Size", value, system });
    });
  }

  it("a lower-case region is not read as a system ('us' may be the word us)", () => {
    expect(sizeOf("send us men's size 10 shoes")).toEqual({
      kind: "variant_option",
      name: "Size",
      value: "10",
    });
  });

  it("two systems in the prompt still give no size", () => {
    const extraction = extractConstraints({ prompt: "US Men's size 10.5 or EU 44.5 shoes" });
    expect(extraction.constraints.some((c) => c.kind === "variant_option")).toBe(false);
    expect(extraction.notes).toContain("size_unclear");
  });

  it("the size number is never a quantity", () => {
    const extraction = extractConstraints({ prompt: "US Men's size 10 pairs of socks" });
    expect(extraction.quantity).toBe(1);
  });
});

describe("dual-system size values (T-05i, T-14 report Q5)", () => {
  function status(value: string, size: string, system?: SizeSystem, name = "Size") {
    const p = withOptions([[name, value]]);
    const v = p.variants[0];
    if (v === undefined) throw new Error("no variant");
    const constraint: Constraint = {
      kind: "variant_option",
      name: "Size",
      value: size,
      ...(system !== undefined ? { system } : {}),
    };
    const result = checkConstraints([constraint], p, v, SHOP);
    return { status: result.checks[0]?.status, evidence: result.checks[0]?.evidence };
  }

  const cases: readonly [string, string, SizeSystem | undefined, ConstraintStatus][] = [
    ["US 10.5 / EU 44.5", "10.5", "US", "met"],
    ["US 10.5 / EU 44.5", "44.5", "EU", "met"],
    ["US 10 / EU 44", "44", "EU", "met"],
    ["US 9.5 / EU 43", "43", "EU", "met"],
    ["EU 44 / US 10", "10", "US", "met"],
    ["44 EU / 10 US", "44", "EU", "met"],
    ["US 10/EU 44", "44", "EU", "met"],
    ["US 10,5 / EU 44,5", "44.5", "EU", "met"],
    ["US 10 / EU 44", "43", "EU", "unmet"],
    ["US 10 / EU 44", "10.5", "US", "unmet"],
    // Fail closed: no conversion, no guessing.
    ["US 10 / EU 44", "44", undefined, "unknown"],
    ["US 10 / EU 44", "10", undefined, "unknown"],
    ["US 10 / EU 44", "9", "UK", "unknown"],
    ["US 10 / US 11", "10", "US", "unknown"],
    ["US 10 / EU 44 / UK 9", "44", "EU", "unknown"],
    ["US 10 / EU 44 / UK 9", "9", "UK", "unknown"],
    ["10 / 44", "44", "EU", "unknown"],
    ["US 10 / 44", "44", "EU", "unknown"],
    ["US 10 / Large", "10", "US", "unknown"],
    ["EU US 44 / UK 9", "44", "EU", "unknown"],
    ["US 10 / EU 44 /", "44", "EU", "unknown"],
  ];
  for (const [value, size, system, expected] of cases) {
    it(`"${value}" against ${system ?? "no system"} ${size} is ${expected}`, () => {
      expect(status(value, size, system).status).toBe(expected);
    });
  }

  it("an option name naming a system with a dual value is unknown", () => {
    expect(status("US 10 / EU 44", "44", "EU", "EU size").status).toBe("unknown");
  });

  it("explains why a buyer size with no system is not compared", () => {
    expect(status("US 10 / EU 44", "44").evidence).toBe(
      `the shop lists this size in two systems and the buyer's size "44" names none; Tote does not guess the system`,
    );
  });

  it("says which system it compared", () => {
    expect(status("US 10 / EU 44", "44", "EU").evidence).toBe(
      `variant size option equals "EU 44" in EU sizes`,
    );
  });

  it("the T14 task builds a cart from the prompt alone", async () => {
    const shoe = withOptions([["Size", "US 10.5 / EU 44.5"]], "951");
    const other = withOptions([["Size", "US 10 / EU 44"]], "952");
    const createCart = vi.fn((shop: ShopDomain, input: CartInput) =>
      Promise.resolve(cartFrom(shop, input)),
    );
    const ucp = fakeUcpClient({
      searchCatalog: () => Promise.resolve({ products: [other, shoe] }),
      createCart,
    });
    const ids = [other, shoe].map((p) => p.variants[0]?.id);
    const { model, inputs } = scriptedModel([
      calls(["search", { query: "trail running shoes" }]),
      calls(["build_cart", { shop: SHOP, lines: [{ variantId: ids[0] }] }]),
      calls(["build_cart", { shop: SHOP, lines: [{ variantId: ids[1] }] }]),
      final("Done."),
    ]);
    const result = await runAgent(
      runOptions(model, createToteTools({ ucp, vault: createHandoffVault() }), {
        task: {
          prompt:
            "Find trail running shoes in US Men's size 10.5, quantity 1 and nothing else, and add them to my cart.",
        },
      }),
    );
    expect(modelText(inputs)).toContain("constraint_gap");
    expect(createCart).toHaveBeenCalledTimes(1);
    expect(createCart.mock.calls[0]?.[1].lines).toEqual([{ variantId: ids[1], quantity: 1 }]);
    expect(result.outcome).toBe("cart_built");
  });
});

describe("one variant per product in a multi-item request (T-05h review item 2)", () => {
  const big = variant({ id: "961", shop: SHOP, size: "44" });
  const small = variant({ id: "962", shop: SHOP, size: "43" });
  const socks = variant({ id: "963", shop: SHOP, size: "M" });
  const shoe = product({ id: "960", title: "Trail Shoe", variants: [big, small] });
  const sock = product({ id: "964", title: "Running Socks", variants: [socks] });

  function setup(products: readonly Product[] = [shoe, sock]) {
    const createCart = vi.fn((shop: ShopDomain, input: CartInput) =>
      Promise.resolve(cartFrom(shop, input)),
    );
    const ucp = fakeUcpClient({ searchCatalog: () => Promise.resolve({ products }), createCart });
    const tools = createToteTools({ ucp, vault: createHandoffVault() });
    return { tools, createCart, ...toolContext({ lines: 2 }) };
  }

  it("refuses two sizes of the same shoe in one cart, before any store request", async () => {
    const env = setup();
    await env.tools.search.execute({ query: "shoes and socks" }, env.context);
    const result = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: big.id }, { variantId: small.id }] },
      env.context,
    );
    expect(result).toMatchObject({ ok: false, error: { code: "quantity_exceeded" } });
    expect(env.createCart).not.toHaveBeenCalled();
  });

  it("refuses a second size of the same shoe in a later cart", async () => {
    const env = setup();
    await env.tools.search.execute({ query: "shoes and socks" }, env.context);
    const first = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: big.id }] },
      env.context,
    );
    expect(first.ok).toBe(true);
    const second = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: small.id }] },
      env.context,
    );
    expect(second).toMatchObject({ ok: false, error: { code: "quantity_exceeded" } });
    expect(env.createCart).toHaveBeenCalledTimes(1);
  });

  it("refuses two concurrent carts with two sizes of the same shoe", async () => {
    const env = setup();
    await env.tools.search.execute({ query: "shoes and socks" }, env.context);
    const results = await Promise.all(
      [big, small].map((v) =>
        env.tools.build_cart.execute({ shop: SHOP, lines: [{ variantId: v.id }] }, env.context),
      ),
    );
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(env.createCart).toHaveBeenCalledTimes(1);
  });

  it("still builds the shoe and the socks", async () => {
    const env = setup();
    await env.tools.search.execute({ query: "shoes and socks" }, env.context);
    const result = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: small.id }, { variantId: socks.id }] },
      env.context,
    );
    expect(result.ok).toBe(true);
  });

  it("a variant of a product whose cart was refused may be carted again", async () => {
    const env = setup();
    env.createCart.mockImplementationOnce(() => Promise.reject(new Error("store down")));
    await env.tools.search.execute({ query: "shoes and socks" }, env.context);
    const failed = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: big.id }] },
      env.context,
    );
    expect(failed.ok).toBe(false);
    const again = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: small.id }] },
      env.context,
    );
    expect(again.ok).toBe(true);
  });

  it("the same product id in another shop is another product", async () => {
    const here = variant({ id: "971", shop: SHOP });
    const there = variant({ id: "972", shop: OTHER_SHOP });
    const env = setup([
      product({ id: "970", variants: [here] }),
      product({ id: "970", variants: [there] }),
    ]);
    // The fake cart id is the same for every cart; core's registry refuses one id in two shops.
    env.createCart.mockImplementation((shop: ShopDomain, input: CartInput) =>
      Promise.resolve({
        ...cartFrom(shop, input),
        id: fakeCartId(
          shop === SHOP ? "gid://shopify/Cart/c1-here" : "gid://shopify/Cart/c2-there",
        ),
      }),
    );
    await env.tools.search.execute({ query: "x" }, env.context);
    const first = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: here.id }] },
      env.context,
    );
    const second = await env.tools.build_cart.execute(
      { shop: OTHER_SHOP, lines: [{ variantId: there.id }] },
      env.context,
    );
    expect([first, second]).toMatchObject([{ ok: true }, { ok: true }]);
  });
});
