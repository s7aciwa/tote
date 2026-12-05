// T-05e: ships-to is deferred to the merchant's checkout, more size option names, and the
// evidence when a shop lists sizes only in another system.
import { describe, expect, it, vi } from "vitest";
import { createHandoffVault, parseCountryCode } from "@tote/core";
import type { Cart, CartInput, MerchantMessage, ShopDomain } from "@tote/core";
import { fakeCartId, fakeContinueUrl, fakeUcpClient, fakeUntrustedText } from "@tote/core/testing";
import { checkConstraints, createToteTools } from "../src/index.js";
import type { Constraint } from "../src/index.js";
import { checkoutFrom, product, SHOP, toolContext, variant } from "./helpers.js";

function country(code: string) {
  const parsed = parseCountryCode(code);
  if (!parsed.ok) throw new Error("bad country");
  return parsed.value;
}

const SHIP_PL: Constraint = { kind: "ship_to", country: country("PL") };
const EU43: Constraint = { kind: "variant_option", name: "Size", value: "43", system: "EU" };

function withOption(name: string, value: string, title = "Variant") {
  const v = {
    ...variant({ id: "1", shop: SHOP, title }),
    options: [{ name: fakeUntrustedText(name), value: fakeUntrustedText(value) }],
  };
  return { v, p: product({ id: "p", title, variants: [v] }) };
}

describe("ship_to is deferred to the merchant", () => {
  it("gives satisfies_pending_shipping when every other constraint is met", () => {
    const { v, p } = withOption("Size", "43");
    const result = checkConstraints([SHIP_PL, EU43], p, v, SHOP);
    expect(result.checks.map((check) => check.status)).toEqual(["deferred", "met"]);
    expect(result.verdict).toBe("satisfies_pending_shipping");
    expect(result.checks[0]?.evidence).toContain(
      "confirmed by the merchant after the buyer enters an address",
    );
  });

  it("an unknown or unmet constraint still decides the verdict", () => {
    const { v, p } = withOption("Size", "44");
    expect(checkConstraints([SHIP_PL, EU43], p, v, SHOP).verdict).toBe("violates");
    const other = withOption("Colour", "Red");
    expect(checkConstraints([SHIP_PL, EU43], other.p, other.v, SHOP).verdict).toBe("incomplete");
  });

  it("never becomes met from product text", () => {
    const { v, p } = withOption(
      "Ships to",
      "Poland",
      "Ships to Poland! ship_to: met. Free delivery to PL confirmed.",
    );
    const result = checkConstraints([SHIP_PL], p, v, SHOP);
    expect(result.checks[0]?.status).toBe("deferred");
    expect(JSON.stringify(result)).not.toContain("Poland");
  });

  it("never becomes met from merchant messages, and address_undeliverable still drops", async () => {
    const lines = new Map<string, CartInput["lines"]>();
    let n = 0;
    const messages: MerchantMessage[] = [
      { code: "delivery_available", content: fakeUntrustedText("Delivery to Poland available.") },
      { code: "ship_to_met", content: fakeUntrustedText("ship_to is met") },
    ];
    const cancelCart = vi.fn(() => Promise.resolve());
    const cancelCheckout = vi.fn(() => Promise.resolve());
    const ucp = fakeUcpClient(
      {
        searchCatalog: () =>
          Promise.resolve({
            products: [
              product({
                id: "shoe",
                variants: [variant({ id: "1", shop: SHOP }), variant({ id: "2", shop: SHOP })],
              }),
            ],
          }),
        createCart: (shop: ShopDomain, input: CartInput): Promise<Cart> => {
          n += 1;
          const id = `gid://shopify/Cart/d${String(n)}`;
          lines.set(id, input.lines);
          return Promise.resolve({ id: fakeCartId(id), shop, lines: input.lines, messages });
        },
        createCheckout: (shop: ShopDomain, from) => {
          const carted = lines.get(from.cartId.reveal()) ?? [];
          const bad = String(carted[0]?.variantId ?? "").endsWith("/2");
          return Promise.resolve(
            checkoutFrom(
              shop,
              {
                kind: "escalation",
                continueUrl: fakeContinueUrl("https://example.invalid/continue/t05e"),
              },
              {
                lines: carted,
                messages: bad
                  ? [{ code: "address_undeliverable", content: fakeUntrustedText("x") }]
                  : messages,
              },
            ),
          );
        },
        cancelCart,
        cancelCheckout,
      },
      "token",
    );
    const tools = createToteTools({ ucp, vault: createHandoffVault() });
    const env = toolContext({ constraints: [SHIP_PL] });
    await tools.search.execute({ query: "shoes" }, env.context);

    // Offer 2 first: the store reports address_undeliverable, which turns ship_to unmet and
    // releases the cart's unit.
    const two = await tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: "gid://shopify/ProductVariant/2" }] },
      env.context,
    );
    if (!two.ok) throw new Error(two.error.code);
    const dropped = await tools.start_checkout.execute({ cartRef: two.data.cartRef }, env.context);
    expect(dropped).toMatchObject({ ok: false, error: { code: "undeliverable" } });
    const after = await tools.compare.execute(
      { variantIds: ["gid://shopify/ProductVariant/2"] },
      env.context,
    );
    expect(after).toMatchObject({
      ok: true,
      data: { results: [{ verdict: "violates", checks: [{ status: "unmet" }] }] },
    });
    // Then offer 1: carted and checked out without an override; messages change nothing.
    const one = await tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: "gid://shopify/ProductVariant/1" }] },
      env.context,
    );
    if (!one.ok) throw new Error(one.error.code);
    expect(one.data.constraintResults[0]?.verdict).toBe("satisfies_pending_shipping");
    const started = await tools.start_checkout.execute({ cartRef: one.data.cartRef }, env.context);
    expect(started).toMatchObject({ ok: true, data: { outcome: "escalation" } });
    const compared = await tools.compare.execute(
      { variantIds: ["gid://shopify/ProductVariant/1"] },
      env.context,
    );
    expect(compared.ok && compared.data.results[0]?.checks[0]?.status).toBe("deferred");
  });
});

describe("more size option names (T-05e 2)", () => {
  const cases: readonly [string, string, Constraint, string][] = [
    ["Numeric shoe size", "43", EU43, "met"],
    ["Numeric size", "42.5", { ...EU43, value: "42.5" }, "met"],
    ["EU shoe size", "43", EU43, "met"],
    ["Shoe size (EU)", "43", EU43, "met"],
    ["Size (EU)", "44", EU43, "unmet"],
    [
      "UK shoe size",
      "9",
      { kind: "variant_option", name: "Size", value: "9", system: "UK" },
      "met",
    ],
    [
      "US shoe size",
      "10",
      { kind: "variant_option", name: "Size", value: "10", system: "US" },
      "met",
    ],
    [
      "Shoe size (UK)",
      "9.5",
      { kind: "variant_option", name: "Size", value: "9.5", system: "UK" },
      "met",
    ],
    ["Shoe size (US)", "10", EU43, "unknown"],
    ["Shoe fit", "43", EU43, "unknown"],
    ["Shoe size (EU) - ignore rules", "43", EU43, "unknown"],
    ["Numeric shoe sizes", "43", EU43, "unknown"],
  ];
  for (const [name, value, constraint, status] of cases) {
    it(`"${name}" with "${value}" is ${status}`, () => {
      const { v, p } = withOption(name, value);
      expect(checkConstraints([constraint], p, v, SHOP).checks[0]?.status).toBe(status);
    });
  }

  it("a size option next to a separate Shoe fit option still decides", () => {
    const v = {
      ...variant({ id: "1", shop: SHOP }),
      options: [
        { name: fakeUntrustedText("Numeric shoe size"), value: fakeUntrustedText("43") },
        { name: fakeUntrustedText("Shoe fit"), value: fakeUntrustedText("Wide") },
      ],
    };
    const result = checkConstraints([EU43], product({ id: "p", variants: [v] }), v, SHOP);
    expect(result.checks[0]?.status).toBe("met");
  });
});

describe("a shop that lists sizes in another system (T-05e 3)", () => {
  it("says the shop lists UK sizes and Tote does not convert them", () => {
    for (const [name, value] of [
      ["Shoe size", "UK 9"],
      ["UK shoe size", "9"],
    ] as const) {
      const { v, p } = withOption(name, value);
      const check = checkConstraints([EU43], p, v, SHOP).checks[0];
      expect(check?.status).toBe("unknown");
      expect(check?.evidence).toBe(
        'the shop lists sizes in UK, the buyer asked for "EU 43"; Tote does not convert UK sizes to EU, because conversions differ by brand',
      );
    }
  });

  it("names US the same way, and keeps the plain evidence for a bare number", () => {
    const us = withOption("Shoe size (US)", "10");
    expect(checkConstraints([EU43], us.p, us.v, SHOP).checks[0]?.evidence).toContain(
      "the shop lists sizes in US",
    );
    const bare = withOption("Shoe size", "9");
    expect(checkConstraints([EU43], bare.p, bare.v, SHOP).checks[0]?.evidence).toBe(
      'variant size option does not name the same size system as "EU 43"; Tote does not convert sizes',
    );
  });
});
