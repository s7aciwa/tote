/**
 * Per-run session state (ADR-001 decisions 6 and 8). The public SessionState holds
 * read-only views: its sets and maps have no add, set, delete or clear at runtime, so a
 * caller holding a SessionState (a surface, later the MCP server) cannot add shops or ids.
 * Tools reach the writable state through a module-private WeakMap, and a hand-built
 * SessionState is refused.
 */
import type {
  Cart,
  CartRef,
  CartRefRegistry,
  CatalogTarget,
  CountryCode,
  HandoffRef,
  Money,
  Product,
  ProductId,
  ShopDomain,
  Variant,
  VariantId,
} from "@tote/core";
import { createCartRefRegistry } from "@tote/core";
import type {
  AgentEvent,
  ConstraintResult,
  SessionOptions,
  SessionState,
  StartCheckoutOutput,
  ToolResult,
} from "./index.js";

/** A variant seen in a structured result, with its product and the catalog target it came from. */
export interface SeenVariant {
  readonly product: Product;
  readonly variant: Variant;
}

/** Writable state behind one SessionState. Only tools and the loop use it. */
export interface SessionInternals {
  readonly seenShops: Set<ShopDomain>;
  readonly seenProducts: Set<ProductId>;
  readonly seenVariants: Map<VariantId, ShopDomain>;
  /**
   * Variants a later result named with a different shop than their first binding. The
   * first binding is kept, and compare and build_cart refuse these with shop_mismatch.
   */
  readonly rebound: Set<VariantId>;
  /**
   * Core's registry for this session: maps each CartRef the model was given to the
   * redacted CartId and its shop. The only way from a model-supplied ref to a cart.
   */
  readonly cartRefs: CartRefRegistry;
  readonly carts: Map<CartRef, Cart>;
  /** Every variant returned so far, with or without a shop. */
  readonly variants: Map<VariantId, SeenVariant>;
  /** Where each product was found, so get_product asks the same catalog. */
  readonly productTargets: Map<ProductId, CatalogTarget>;
  /** The ship-to country of the search that returned each product, for get_product context. */
  readonly productCountries: Map<ProductId, CountryCode>;
  /**
   * Variants whose record came from a get_product response. A later search never replaces
   * them: the price shown and the price judged come from the product page (T-05d).
   */
  readonly productPage: Set<VariantId>;
  /** The search price of a variant whose product page price differs from it. */
  readonly searchPrices: Map<VariantId, Money>;
  /** Products that already had their size follow-up get_product in this run (T-03d). */
  readonly sizeFollowUps: Set<ProductId>;
  /**
   * Products whose product.options show the buyer's size is not sold: "unavailable" (the
   * matching value has available or exists false) or "absent" (every value is another size).
   * The Size check of every variant of such a product is "unmet" (T-03d).
   */
  readonly sizeOutcomes: Map<ProductId, "unavailable" | "absent">;
  /** Latest constraint result per variant, from compare or build_cart. */
  readonly results: Map<VariantId, ConstraintResult>;
  readonly cartHandoffs: Map<CartRef, HandoffRef>;
  /**
   * The start_checkout result per cart, kept while pending and after success, so one cart
   * gets at most one merchant checkout per session. Failures are removed.
   */
  readonly checkouts: Map<CartRef, Promise<ToolResult<StartCheckoutOutput>>>;
  readonly handoffs: HandoffRef[];
  /** Revealed continue_url values, used only to redact them from model-facing text. */
  readonly secrets: Set<string>;
  constraintOverrides: number;
  /**
   * Variants on lines of carts built (or being built) in this session, each with the key of
   * its product (shop and product id). Their number may not pass SessionState.lines, and
   * neither a variant here nor another variant of its product gets a second line (T-06
   * re-check item 5, T-05h, T-05i).
   */
  readonly cartedVariants: Map<VariantId, string>;
  overrideAttempts: number;
  /**
   * Variants whose cart or checkout carried the merchant message code address_undeliverable
   * in this run. Their ship_to check is "unmet" and build_cart refuses them (T-05c).
   */
  readonly undeliverable: Set<VariantId>;
  /** Carts dropped because the store could not deliver them (at most MAX_UNDELIVERABLE_OFFERS). */
  undeliverableOffers: number;
  /** Variants the store reported out of stock (merchandise_out_of_stock) in this run (T-05f). */
  readonly outOfStock: Set<VariantId>;
  emit(event: AgentEvent): void;
}

const internals = new WeakMap<SessionState, SessionInternals>();

/** A read-only view of a Set: reads delegate to it, and there are no mutating methods. */
class ReadonlySetView<T> implements ReadonlySet<T> {
  readonly #set: ReadonlySet<T>;

  constructor(set: ReadonlySet<T>) {
    this.#set = set;
  }

  get size(): number {
    return this.#set.size;
  }

  has(value: T): boolean {
    return this.#set.has(value);
  }

  forEach(callback: (value: T, key: T, set: ReadonlySet<T>) => void): void {
    for (const value of this.#set) callback(value, value, this);
  }

  entries(): SetIterator<[T, T]> {
    return this.#set.entries();
  }

  keys(): SetIterator<T> {
    return this.#set.keys();
  }

  values(): SetIterator<T> {
    return this.#set.values();
  }

  [Symbol.iterator](): SetIterator<T> {
    return this.#set.values();
  }
}

/** A read-only view of a Map: reads delegate to it, and there are no mutating methods. */
class ReadonlyMapView<K, V> implements ReadonlyMap<K, V> {
  readonly #map: ReadonlyMap<K, V>;

  constructor(map: ReadonlyMap<K, V>) {
    this.#map = map;
  }

  get size(): number {
    return this.#map.size;
  }

  get(key: K): V | undefined {
    return this.#map.get(key);
  }

  has(key: K): boolean {
    return this.#map.has(key);
  }

  forEach(callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void): void {
    for (const [key, value] of this.#map) callback(value, key, this);
  }

  entries(): MapIterator<[K, V]> {
    return this.#map.entries();
  }

  keys(): MapIterator<K> {
    return this.#map.keys();
  }

  values(): MapIterator<V> {
    return this.#map.values();
  }

  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.#map.entries();
  }
}

/**
 * Creates the state for one run. seenShops is seeded from shopScope.configuredShops (and
 * the shop of a shop defaultSearchTarget), never from merchant or model text
 * (ADR-001 decision 9).
 */
export function createSession(options: SessionOptions): SessionState {
  const target = options.shopScope.defaultSearchTarget;
  const seenShops = new Set<ShopDomain>(options.shopScope.configuredShops);
  if (target.kind === "shop") seenShops.add(target.shop);
  const onEvent = options.onEvent;
  const state: SessionInternals = {
    seenShops,
    seenProducts: new Set(),
    seenVariants: new Map(),
    rebound: new Set(),
    cartRefs: createCartRefRegistry(),
    carts: new Map(),
    variants: new Map(),
    productTargets: new Map(),
    productCountries: new Map(),
    productPage: new Set(),
    searchPrices: new Map(),
    sizeFollowUps: new Set(),
    sizeOutcomes: new Map(),
    results: new Map(),
    cartHandoffs: new Map(),
    checkouts: new Map(),
    handoffs: [],
    secrets: new Set(),
    constraintOverrides: 0,
    cartedVariants: new Map(),
    overrideAttempts: 0,
    undeliverable: new Set(),
    undeliverableOffers: 0,
    outOfStock: new Set(),
    emit: (event) => onEvent?.(event),
  };
  const session: SessionState = Object.freeze({
    seenShops: new ReadonlySetView(state.seenShops),
    seenProducts: new ReadonlySetView(state.seenProducts),
    seenVariants: new ReadonlyMapView(state.seenVariants),
    defaultSearchTarget: target,
    carts: new ReadonlyMapView(state.carts),
    constraints: Object.freeze([...options.constraints]),
    quantity: lineQuantity(options.quantity),
    lines: lineQuantity(options.lines),
  });
  internals.set(session, state);
  return session;
}

/**
 * The value when it is a whole number from 1 to 10 (core's LineQuantityRange for a quantity,
 * the same bound for a line count), else 1.
 */
function lineQuantity(value: number | undefined): number {
  return value !== undefined && Number.isInteger(value) && value >= 1 && value <= 10 ? value : 1;
}

/** The writable state of a session made by createSession. Throws for any other object. */
export function sessionInternals(session: SessionState): SessionInternals {
  const state = internals.get(session);
  if (state === undefined) {
    throw new Error("The SessionState was not created by createSession from @tote/agent.");
  }
  return state;
}

/**
 * Records the products of a catalog result: ids, and shops only from Variant.shop. Each
 * variant keeps its first shop binding (ADR-001 decision 6).
 */
export function recordProducts(
  state: SessionInternals,
  products: readonly Product[],
  target: CatalogTarget,
  source: "search" | "product_page" = "search",
): void {
  for (const product of products) {
    state.seenProducts.add(product.id);
    if (!state.productTargets.has(product.id)) state.productTargets.set(product.id, target);
    for (const variant of product.variants) {
      const before = state.variants.get(variant.id)?.variant.price;
      if (source === "product_page") {
        // The product page wins; remember the search price when it disagreed.
        if (
          before !== undefined &&
          !samePrice(before, variant.price) &&
          !state.productPage.has(variant.id)
        ) {
          state.searchPrices.set(variant.id, before);
        }
        state.productPage.add(variant.id);
        state.variants.set(variant.id, { product, variant });
      } else if (state.productPage.has(variant.id)) {
        if (!samePrice(state.variants.get(variant.id)?.variant.price, variant.price)) {
          state.searchPrices.set(variant.id, variant.price);
        }
      } else {
        state.variants.set(variant.id, { product, variant });
      }
      if (variant.shop === undefined) continue;
      state.seenShops.add(variant.shop);
      const bound = state.seenVariants.get(variant.id);
      // The first binding stays; a different shop later marks the variant as rebound.
      if (bound === undefined) state.seenVariants.set(variant.id, variant.shop);
      else if (bound !== variant.shop) state.rebound.add(variant.id);
    }
  }
}

function samePrice(a: Money | undefined, b: Money): boolean {
  return a !== undefined && a.currency === b.currency && a.minorUnits === b.minorUnits;
}

/** Replaces every known continue_url value in text with "[redacted]". */
export function redactSecrets(state: SessionInternals, text: string): string {
  let out = text;
  for (const secret of state.secrets) {
    if (out.includes(secret)) out = out.split(secret).join("[redacted]");
  }
  return out;
}
