// T-06c item 3 (T-04 review item 6): caps on the in-memory ref registries. These drop refs;
// they never stop a value from being scrubbed. The scrubber registry is tested in
// scrubber-registry.test.ts.
import { describe, expect, it } from "vitest";
import { MAX_CART_REFS, MemoryCartRefRegistry } from "../src/cartref.js";
import { MAX_HANDOFFS, MemoryHandoffVault } from "../src/handoff.js";
import type { CartRef, HandoffRef } from "../src/index.js";
import { parseCartId } from "../src/parsers.js";
import { fakeContinueUrl, fakeShopDomain } from "../src/testing.js";

const SHOP = fakeShopDomain("shop.example.com");

/** The item at an index, or a test failure. */
function at<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`no item ${index}`);
  return item;
}

describe("cart ref registry", () => {
  const cart = (i: number) => parseCartId(`gid://shopify/Cart/cart_cap${i}`);

  it(`holds at most ${MAX_CART_REFS} carts and drops the least recently used`, () => {
    const registry = new MemoryCartRefRegistry();
    const refs: CartRef[] = [];
    for (let i = 0; i < MAX_CART_REFS; i += 1) refs.push(registry.put(cart(i), SHOP));
    // Resolving ref 0 makes it recent, so ref 1 is dropped first.
    expect(registry.resolve(at(refs, 0))).toBeDefined();
    registry.put(cart(MAX_CART_REFS), SHOP);
    expect(registry.resolve(at(refs, 1))).toBeUndefined();
    expect(registry.resolve(at(refs, 0))).toBeDefined();
    expect(registry.resolve(at(refs, 2))).toBeDefined();
  });

  it("gives a dropped cart a new ref when it is put again", () => {
    const registry = new MemoryCartRefRegistry();
    const first = registry.put(cart(0), SHOP);
    for (let i = 1; i <= MAX_CART_REFS; i += 1) registry.put(cart(i), SHOP);
    expect(registry.resolve(first)).toBeUndefined();
    const again = registry.put(cart(0), SHOP);
    expect(again).not.toBe(first);
    expect(registry.resolve(again)?.cartId.reveal()).toBe("gid://shopify/Cart/cart_cap0");
  });

  it("putting a known cart again makes it recent", () => {
    const registry = new MemoryCartRefRegistry();
    const first = registry.put(cart(0), SHOP);
    for (let i = 1; i < MAX_CART_REFS; i += 1) registry.put(cart(i), SHOP);
    expect(registry.put(cart(0), SHOP)).toBe(first);
    registry.put(cart(MAX_CART_REFS), SHOP);
    expect(registry.resolve(first)).toBeDefined();
  });
});

describe("handoff vault", () => {
  const url = (i: number) => fakeContinueUrl(`https://example.invalid/continue/cap-${i}`);

  it(`holds at most ${MAX_HANDOFFS} urls and drops the least recently used`, () => {
    const vault = new MemoryHandoffVault();
    const refs: HandoffRef[] = [];
    for (let i = 0; i < MAX_HANDOFFS; i += 1) refs.push(vault.put(url(i), SHOP, "checkout"));
    expect(vault.resolve(at(refs, 0))).toBeDefined();
    vault.put(url(MAX_HANDOFFS), SHOP, "cart");
    expect(vault.resolve(at(refs, 1))).toBeUndefined();
    expect(vault.resolve(at(refs, 0))?.reveal()).toBe("https://example.invalid/continue/cap-0");
    expect(vault.resolve(at(refs, 2))).toBeDefined();
  });
});
