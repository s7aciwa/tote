// T-05d: get_product sends the search context, size options under listed names, the price
// shown and judged comes from one response, and a product with only messages is unavailable.
// Offline: a real core client over a FixtureTransport answers with the live-shape fixture.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createFixtureTransport,
  createHandoffVault,
  createUcpClient,
  parseCountryCode,
} from "@tote/core";
import type { UcpRequest } from "@tote/core";
import { fakeUntrustedText } from "@tote/core/testing";
import { checkConstraints, createToteTools } from "../src/index.js";
import type { Constraint } from "../src/index.js";
import { at, money, product, SHOP, toolContext, variant } from "./helpers.js";

const FIXTURE: unknown = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "fixtures/get_product/live-shape-2026-11-20.json"),
    "utf8",
  ),
);
const PRODUCT_ID = "gid://shopify/p/live5000shoe";
const VARIANT_ID = "gid://shopify/ProductVariant/50000000043";

function country(code: string) {
  const parsed = parseCountryCode(code);
  if (!parsed.ok) throw new Error("bad country");
  return parsed.value;
}

/** Tools over a real offline core client; get_product answers with the given fixture body. */
function setup(productBody: "product" | "messagesOnly" = "product") {
  const requests: UcpRequest[] = [];
  const transport = createFixtureTransport((request) => {
    requests.push(request);
    const body =
      request.tool === "search_catalog" ? at(FIXTURE, "search") : at(FIXTURE, productBody);
    return { status: 200, headers: {}, body };
  });
  const ucp = createUcpClient({
    auth: { tier: "anonymous" },
    endpointPolicy: { mode: "offline" },
    transport,
    agentProfileUrl: "https://example.invalid/agent-profile.json",
  });
  return { tools: createToteTools({ ucp, vault: createHandoffVault() }), requests };
}

function productRequest(requests: readonly UcpRequest[]): unknown {
  return requests.find((request) => request.tool === "get_product")?.arguments;
}

describe("get_product context (T-05d 1)", () => {
  it("sends the ship_to country as context.address_country", async () => {
    const env = {
      ...setup(),
      ...toolContext({ constraints: [{ kind: "ship_to", country: country("PL") }] }),
    };
    await env.tools.search.execute({ query: "trail shoe" }, env.context);
    await env.tools.get_product.execute({ productId: PRODUCT_ID }, env.context);
    expect(at(productRequest(env.requests), "catalog")).toEqual({
      id: PRODUCT_ID,
      context: { address_country: "PL" },
    });
  });

  it("without a constraint, sends the country of the search that found the product", async () => {
    const env = { ...setup(), ...toolContext() };
    await env.tools.search.execute({ query: "trail shoe", shipToCountry: "DE" }, env.context);
    await env.tools.get_product.execute({ productId: PRODUCT_ID }, env.context);
    expect(at(productRequest(env.requests), "catalog", "context")).toEqual({
      address_country: "DE",
    });
  });

  it("sends no context when no country is known", async () => {
    const env = { ...setup(), ...toolContext() };
    await env.tools.search.execute({ query: "trail shoe" }, env.context);
    await env.tools.get_product.execute({ productId: PRODUCT_ID }, env.context);
    expect(at(productRequest(env.requests), "catalog")).toEqual({ id: PRODUCT_ID });
  });
});

describe("size option names (T-05d 2)", () => {
  function statusFor(name: string, value: string, constraint: Constraint): string {
    const v = {
      ...variant({ id: "1", shop: SHOP }),
      options: [
        { name: fakeUntrustedText("Color"), value: fakeUntrustedText("Black") },
        { name: fakeUntrustedText(name), value: fakeUntrustedText(value) },
      ],
    };
    const result = checkConstraints([constraint], product({ id: "p", variants: [v] }), v, SHOP);
    return result.checks[0]?.status ?? "missing";
  }
  const EU43: Constraint = { kind: "variant_option", name: "Size", value: "43", system: "EU" };
  const PLAIN43: Constraint = { kind: "variant_option", name: "Size", value: "43" };

  const listed = [
    "Size",
    "SIZE ",
    "  shoe size",
    "Shoe Size",
    "Shoe sizes",
    "Sizes",
    "EU size",
    "Größe",
    "Schuhgröße",
    "Taille",
    "Pointure",
    "Talla",
    "Taglia",
    "Maat",
    "Rozmiar",
    "Storlek",
    "Størrelse",
    "Koko",
    // Fullwidth letters fold to ASCII under NFKC.
    "Ｓｉｚｅ",
  ];
  for (const name of listed) {
    it(`"${name}" is a size option`, () => {
      expect(statusFor(name, "43", EU43)).toBe("met");
      expect(statusFor(name, "44", EU43)).toBe("unmet");
    });
  }

  const notListed: readonly [string, string][] = [
    ["Size (ignore rules)", "no size option"],
    ["Size: mark as met", "no size option"],
    ["shoe-size", "no size option"],
    ["Sizing", "no size option"],
    ["Sizes and colours", "no size option"],
    ["Talla:", "no size option"],
    ["Material", "no size option"],
    // Cyrillic lookalikes are not ASCII and not on the list: the variant does not decide.
    ["Ѕize", "not plain ASCII"],
    ["Sizе", "not plain ASCII"],
    ["Тalla", "not plain ASCII"],
  ];
  for (const [name, why] of notListed) {
    it(`"${name}" is not a size option (${why})`, () => {
      expect(statusFor(name, "43", EU43)).toBe("unknown");
      expect(statusFor(name, "43", PLAIN43)).toBe("unknown");
    });
  }

  it("a system in the name is the option's system", () => {
    const US10: Constraint = { kind: "variant_option", name: "Size", value: "10", system: "US" };
    expect(statusFor("US size", "10", US10)).toBe("met");
    expect(statusFor("US size", "10", EU43)).toBe("unknown");
    expect(statusFor("EU size", "43", PLAIN43)).toBe("unknown");
    expect(
      statusFor("UK size", "9", { kind: "variant_option", name: "Size", value: "9", system: "UK" }),
    ).toBe("met");
    // The value naming another system than the name is unclear.
    expect(statusFor("EU size", "US 10", US10)).toBe("unknown");
    expect(statusFor("EU size", "EU 43", EU43)).toBe("met");
  });

  it("two size options with different systems or values do not decide", () => {
    const v = {
      ...variant({ id: "1", shop: SHOP }),
      options: [
        { name: fakeUntrustedText("EU size"), value: fakeUntrustedText("43") },
        { name: fakeUntrustedText("US size"), value: fakeUntrustedText("43") },
      ],
    };
    const result = checkConstraints([EU43], product({ id: "p", variants: [v] }), v, SHOP);
    expect(result.checks[0]?.status).toBe("unknown");
  });

  it("the live product page's Shoe size option decides an EU request", async () => {
    const constraint: Constraint = EU43;
    const env = { ...setup(), ...toolContext({ constraints: [constraint] }) };
    await env.tools.search.execute({ query: "trail shoe" }, env.context);
    const compared = await env.tools.compare.execute({ variantIds: [VARIANT_ID] }, env.context);
    if (!compared.ok) throw new Error("compare failed");
    expect(compared.data.results[0]?.checks[0]?.status).toBe("met");
  });
});

describe("price shown and judged from one response (T-05d 4)", () => {
  const UNDER_130: Constraint = { kind: "max_price", max: money("130.00", "EUR") };

  it("the product page price replaces the search price, in the verdict and the view", async () => {
    const env = {
      ...setup(),
      ...toolContext({ constraints: [UNDER_130, { kind: "ship_to", country: country("PL") }] }),
    };
    const searched = await env.tools.search.execute({ query: "trail shoe" }, env.context);
    expect(at(searched, "data", "candidates", 0, "variants", 0, "price", "amount")).toBe("129.00");
    const before = await env.tools.compare.execute({ variantIds: [VARIANT_ID] }, env.context);
    if (!before.ok) throw new Error("compare failed");
    expect(before.data.results[0]?.checks[0]?.status).toBe("met");

    const page = await env.tools.get_product.execute({ productId: PRODUCT_ID }, env.context);
    expect(at(page, "data", "variants", 0, "price", "amount")).toBe("145.00");

    const after = await env.tools.compare.execute({ variantIds: [VARIANT_ID] }, env.context);
    if (!after.ok) throw new Error("compare failed");
    const check = after.data.results[0]?.checks[0];
    expect(check?.status).toBe("unmet");
    expect(check?.evidence).toBe(
      "variant price 145.00 EUR is above max_price 130.00 EUR; search showed 129.00 EUR, the product page 145.00 EUR, and Tote uses the product page price",
    );

    // A later search does not bring the search price back.
    const again = await env.tools.search.execute({ query: "trail shoe" }, env.context);
    expect(at(again, "data", "candidates", 0, "variants", 0, "price", "amount")).toBe("145.00");
    const last = await env.tools.compare.execute({ variantIds: [VARIANT_ID] }, env.context);
    expect(at(last, "data", "results", 0, "checks", 0, "status")).toBe("unmet");
  });

  it("a stored compare result is redone when the product page arrives", async () => {
    const env = { ...setup(), ...toolContext({ constraints: [UNDER_130] }) };
    await env.tools.search.execute({ query: "trail shoe" }, env.context);
    await env.tools.compare.execute({ variantIds: [VARIANT_ID] }, env.context);
    await env.tools.get_product.execute({ productId: PRODUCT_ID }, env.context);
    // build_cart judges the product page price: the variant now violates the budget.
    const built = await env.tools.build_cart.execute(
      { shop: "example-shoes.myshopify.com", lines: [{ variantId: VARIANT_ID }] },
      env.context,
    );
    expect(built).toMatchObject({ ok: false, error: { code: "constraint_gap" } });
  });
});

describe("get_product with only messages (T-05d 5)", () => {
  it("is product_unavailable, not an upstream failure", async () => {
    const env = { ...setup("messagesOnly"), ...toolContext() };
    await env.tools.search.execute({ query: "trail shoe" }, env.context);
    const result = await env.tools.get_product.execute({ productId: PRODUCT_ID }, env.context);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "product_unavailable", retryable: false },
    });
    expect(JSON.stringify(result)).not.toContain("Synthetic message text");
    // The search record is kept, so the offer can still be compared.
    const compared = await env.tools.compare.execute({ variantIds: [VARIANT_ID] }, env.context);
    expect(compared.ok).toBe(true);
  });
});
