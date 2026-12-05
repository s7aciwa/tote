import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { UcpError } from "./errors.js";
import type { CartId, CartRef, CartRefRegistry, ShopDomain } from "./index.js";
import { parseShopDomain, revealCartId } from "./parsers.js";

/** Random bytes per ref: 128 bits, so a guessed ref matches with negligible probability. */
const REF_BYTES = 16;
const PLACEHOLDER = "[cart ref registry]";
/**
 * Most carts one registry holds (T-04 review item 6). When full, the cart put or resolved
 * longest ago is dropped and its ref stops resolving, which the agent reports as an unknown
 * cart. Create one registry per session to keep sessions apart.
 */
export const MAX_CART_REFS = 1000;

interface Entry {
  readonly cartId: CartId;
  readonly shop: ShopDomain;
}

/** A fresh random CartRef. Holds nothing of the cart id or the shop. */
export function mintCartRef(): CartRef {
  return `cart_${randomBytes(REF_BYTES).toString("base64url")}` as CartRef;
}

/**
 * In-memory CartRefRegistry (ADR-001 decision 7, lead decision on the T-04 blocker). The
 * model sees only CartRef values; the agent resolves them to the redacted CartId and its
 * shop. Refs come from node:crypto randomBytes, never Math.random. Putting the same cart
 * id and shop again returns the same ref; the same cart id with another shop is refused.
 * Nothing is persisted; entries live as long as the registry object, at most MAX_CART_REFS
 * of them.
 */
export class MemoryCartRefRegistry implements CartRefRegistry {
  readonly #entries = new Map<CartRef, Entry>();
  /** Revealed cart id to its ref, so a cart keeps one ref per registry. */
  readonly #refs = new Map<string, CartRef>();

  put(cartId: CartId, shop: ShopDomain): CartRef {
    const wireId = revealCartId(cartId);
    const checkedShop = parseShopDomain(shop);
    const known = this.#refs.get(wireId);
    if (known !== undefined) {
      const entry = this.#entries.get(known);
      if (entry?.shop !== checkedShop) {
        throw new UcpError("invalid_input", {
          message: "The cart is already registered for a different shop.",
          hint: "Use the shop the cart was created on.",
        });
      }
      this.#touch(known, entry);
      return known;
    }
    if (this.#entries.size >= MAX_CART_REFS) this.#dropOldest();
    let ref: CartRef;
    do {
      ref = mintCartRef();
    } while (this.#entries.has(ref));
    this.#entries.set(ref, { cartId, shop: checkedShop });
    this.#refs.set(wireId, ref);
    return ref;
  }

  resolve(ref: CartRef): { readonly cartId: CartId; readonly shop: ShopDomain } | undefined {
    if (typeof ref !== "string") return undefined;
    const entry = this.#entries.get(ref);
    if (entry === undefined) return undefined;
    this.#touch(ref, entry);
    return { cartId: entry.cartId, shop: entry.shop };
  }

  /** Marks an entry as the most recently used one. */
  #touch(ref: CartRef, entry: Entry): void {
    this.#entries.delete(ref);
    this.#entries.set(ref, entry);
  }

  /** Drops the least recently used entry and its reverse mapping. */
  #dropOldest(): void {
    const oldest = this.#entries.entries().next().value;
    if (oldest === undefined) return;
    const [ref, entry] = oldest;
    this.#entries.delete(ref);
    this.#refs.delete(revealCartId(entry.cartId));
  }

  toJSON(): string {
    return PLACEHOLDER;
  }

  toString(): string {
    return PLACEHOLDER;
  }

  [inspect.custom](): string {
    return PLACEHOLDER;
  }
}
