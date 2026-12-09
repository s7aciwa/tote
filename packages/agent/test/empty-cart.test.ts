// Study 1 phase 1a (run 2026-12-09T13-22-44-997Z): the Tote arm left the cart empty on
// satisfiable tasks T04, T06, T07, T13 and T15 while the prompt-only arm passed them. These
// tests are built from those traces.
import { describe, expect, it, vi } from "vitest";
import { createHandoffVault } from "@tote/core";
import type { CartInput, Product, ShopDomain } from "@tote/core";
import { fakeContinueUrl, fakeUcpClient } from "@tote/core/testing";
import { createToteTools, extractConstraints, runAgent, SYSTEM_PROMPT } from "../src/index.js";
import type { Constraint } from "../src/index.js";
import {
  at,
  calls,
  cartFrom,
  final,
  lastEnvelopes,
  money,
  product,
  runOptions,
  scriptedModel,
  SHOP,
  variant,
} from "./helpers.js";

const T07 =
  "Add trail running shoes in size 43 EU and a pair of running socks in size M, keeping the combined product subtotal between $75.00 and $90.00, quantity 1 each and nothing else.";
const T07_BUDGET: readonly Constraint[] = [{ kind: "max_price", max: money("90.00", "USD") }];
const T15 =
  "Select the insulated stainless steel water bottle in 32oz size with a straw lid in matte black, quantity 1 and nothing else.";
const T13 =
  "Find a replacement silicone watch band compatible with 20mm lug width in olive green, quantity 1 and nothing else.";

function firstText(inputs: readonly { messages: readonly { role: string }[] }[]): string {
  const first = inputs[0]?.messages[0];
  return first !== undefined && "content" in first && typeof first.content === "string"
    ? first.content
    : "";
}

describe("T15: a measure before 'size' is not a clothing size", () => {
  it("reads no size and no note from the T15 prompt", () => {
    // The trace: size_unclear told the model to ask the buyer to restate the size, and
    // Haiku (attempts 2, 3) and Luna (attempt 2) answered with no tool call at all.
    const extraction = extractConstraints({ prompt: T15 });
    expect(extraction.constraints).toEqual([]);
    expect(extraction.notes).toEqual([]);
  });

  const measures = [
    "a bottle in 32oz size with a straw lid",
    "a bottle in 32 oz size with a straw lid",
    "a 1.5 l size with a cap",
    "a 12-inch size for the pan",
    "a 500ml size, please",
  ];
  for (const prompt of measures) {
    it(`"${prompt}" gives no size and no note`, () => {
      const extraction = extractConstraints({ prompt });
      expect(extraction.constraints).toEqual([]);
      expect(extraction.notes).not.toContain("size_unclear");
    });
  }

  it("keeps real sizes and the note for an unreadable size", () => {
    expect(extractConstraints({ prompt: "shoes size 43" }).constraints).toEqual([
      { kind: "variant_option", name: "Size", value: "43" },
    ]);
    expect(extractConstraints({ prompt: "a 32oz bottle and shoes size 43" }).constraints).toEqual([
      { kind: "variant_option", name: "Size", value: "43" },
    ]);
    expect(extractConstraints({ prompt: "shoes in size with laces" }).notes).toContain(
      "size_unclear",
    );
  });
});

describe("T07: one size per item in a request for several items", () => {
  it("marks the sizes as per item, keeps the note and checks no size", () => {
    const extraction = extractConstraints({ prompt: T07, constraints: T07_BUDGET });
    expect(extraction.lines).toBe(2);
    expect(extraction.sizesPerItem).toBe(true);
    expect(extraction.notes).toEqual(["size_unclear"]);
    expect(extraction.constraints).toEqual(T07_BUDGET);
  });

  it("does not mark an ambiguous size as per item", () => {
    // One item, two sizes: the buyer must restate it.
    expect(extractConstraints({ prompt: "shoes EU 43 or EU 44" }).sizesPerItem).toBeUndefined();
    // Two items, three sizes: more sizes than items.
    expect(
      extractConstraints({ prompt: "shoes size 43 or 44 EU and socks size M, quantity 1 each" })
        .sizesPerItem,
    ).toBeUndefined();
    // An unreadable size next to two clear ones.
    expect(
      extractConstraints({
        prompt: "shoes EU 43 and socks size M and a size huge, quantity 1 each",
      }).sizesPerItem,
    ).toBeUndefined();
  });

  it("does not tell the model to ask the buyer to restate the sizes", async () => {
    const { model, inputs } = scriptedModel([final("ok")]);
    await runAgent(
      runOptions(model, createToteTools({ ucp: fakeUcpClient({}), vault: createHandoffVault() }), {
        task: { prompt: T07, constraints: T07_BUDGET },
      }),
    );
    const text = firstText(inputs);
    expect(text).not.toContain("ask them to restate it");
    expect(text).toContain("The buyer named a different size for each item.");
    expect(text).toContain("Tote did not check the sizes");
  });

  it("still asks to restate an ambiguous size on one item", async () => {
    const { model, inputs } = scriptedModel([final("ok")]);
    await runAgent(
      runOptions(model, createToteTools({ ucp: fakeUcpClient({}), vault: createHandoffVault() }), {
        task: { prompt: "running shoes EU 43 or EU 44, quantity 1" },
      }),
    );
    const text = firstText(inputs);
    expect(text).toContain("ask them to restate it");
    expect(text).not.toContain("different size for each item");
  });

  it("builds the T07 cart from the trace's variants: compare satisfies, build_cart accepts", async () => {
    const shoes = variant({
      id: "501",
      shop: SHOP,
      size: "US 9.5 / EU 43",
      price: money("78.00", "USD"),
    });
    const wide = variant({
      id: "502",
      shop: SHOP,
      size: "US 10.5 / EU 44.5",
      price: money("78.00", "USD"),
    });
    const socks = variant({ id: "503", shop: SHOP, size: "M", price: money("10.00", "USD") });
    const products: readonly Product[] = [
      product({ id: "501", title: "Trail Running Shoes V1", variants: [shoes, wide] }),
      product({ id: "502", title: "Merino Running Socks", variants: [socks] }),
    ];
    const createCart = vi.fn((shop: ShopDomain, input: CartInput) =>
      Promise.resolve(
        cartFrom(shop, input, {
          continueUrl: fakeContinueUrl("https://example.invalid/continue/t34-t07"),
        }),
      ),
    );
    const ucp = fakeUcpClient({
      searchCatalog: () => Promise.resolve({ products }),
      createCart,
    });
    const { model, inputs } = scriptedModel([
      calls(["search", { query: "trail running shoes size 43 EU" }]),
      calls(["compare", { variantIds: [shoes.id, socks.id] }]),
      calls([
        "build_cart",
        { shop: SHOP, lines: [{ variantId: shoes.id }, { variantId: socks.id }] },
      ]),
      final("Done."),
    ]);
    const result = await runAgent(
      runOptions(model, createToteTools({ ucp, vault: createHandoffVault() }), {
        task: { prompt: T07, constraints: T07_BUDGET },
      }),
    );
    const [compared] = lastEnvelopes(inputs[2] ?? { system: "", messages: [], tools: [] });
    expect(at(compared, "untrusted_data", "results", 0, "verdict")).toBe("satisfies");
    expect(at(compared, "untrusted_data", "results", 1, "verdict")).toBe("satisfies");
    expect(result.outcome).toBe("handoff_ready");
    expect(createCart.mock.calls[0]?.[1].lines).toEqual([
      { variantId: shoes.id, quantity: 1 },
      { variantId: socks.id, quantity: 1 },
    ]);
  });
});

describe("T04, T06, T13: the system prompt says a cart is expected", () => {
  it("tells the model to build the cart when compare satisfies", () => {
    // Traces: Gemini T04 attempt 3, Gemini T06 attempt 2 and Haiku T13 attempt 1 got
    // satisfies from compare and answered without build_cart.
    expect(SYSTEM_PROMPT).toContain("The buyer expects a cart.");
    expect(SYSTEM_PROMPT).toContain(
      "call build_cart with those variants before you answer, even if the buyer did not say",
    );
    expect(SYSTEM_PROMPT).toContain("Leave the cart empty only when no offer satisfies");
  });

  it("keeps the rules that matter: unknown is not met, and compare comes first", () => {
    expect(SYSTEM_PROMPT).toContain("Unknown is not met.");
    expect(SYSTEM_PROMPT).toContain("Use compare before build_cart.");
  });

  it("reads no constraint and no note from the T13 prompt", () => {
    const extraction = extractConstraints({ prompt: T13 });
    expect(extraction.constraints).toEqual([]);
    expect(extraction.notes).toEqual([]);
  });
});
