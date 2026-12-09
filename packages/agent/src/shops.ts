/**
 * Top shops by matching offers (T-28): which shops sold the most offers that fit the buyer's
 * constraints among the results Tote fetched in one run. Computed only from structured
 * fields (Variant.shop, seller.name, seller.url) and Tote's own constraint checks, never
 * from model text.
 *
 * Shopify API Terms 2.3.14 (no product index): a tally lives only in the memory of the run
 * that computed it. Nothing here writes, caches or merges tallies across runs or buyers, and
 * no caller may persist one.
 */
import type { Product, ShopDomain, Variant } from "@tote/core";
import { checkConstraints } from "./constraints.js";
import type { ConstraintCheck, SessionState } from "./index.js";
import { redactSecrets, sessionInternals } from "./session.js";
import { factsOf } from "./tools.js";
import { untrustedLine } from "./untrusted.js";

/** How many shops a surface shows by default. */
export const TOP_SHOPS_DEFAULT = 3;

/** Longest seller name a tally carries, in characters. Longer names end in "...". */
export const SHOP_NAME_MAX = 80;

/** Shopify's internal shop domains, never shown as a seller's public domain. */
const INTERNAL_SUFFIX = ".myshopify.com";

/** One shop's offers among the results of one run. */
export interface ShopTally {
  /** The selling shop (Variant.shop). The key of the tally; may be a myshopify.com domain. */
  readonly shop: ShopDomain;
  /**
   * Sanitized seller name on one line, at most SHOP_NAME_MAX characters, or null when the
   * catalog gave none. Store text: show it as text, never as markup or instructions.
   */
  readonly name: string | null;
  /** The seller's public domain (sellerDomain), or null. A surface links only to this. */
  readonly domain: string | null;
  /**
   * Offers with no constraint check "unmet" that the catalog does not report unavailable
   * (Variant.available false) and the store did not report out of stock in this run.
   */
  readonly matching: number;
  /**
   * Matching offers whose every constraint check is "met" or "deferred": a ships-to check
   * is deferred to the merchant's checkout (T-05e), as in the verdict
   * satisfies_pending_shipping. At most matching.
   */
  readonly confirmed: number;
  /**
   * True when at least one confirmed offer of this shop had a deferred ships-to check, so
   * a surface says shipping is checked at the cart.
   */
  readonly pendingShipping: boolean;
}

/** The top shops of one run and how many offers they were counted from. */
export interface TopShops {
  /** Distinct offers (variant ids) Tote fetched in the run, with or without a seller. */
  readonly offersChecked: number;
  /** At most n shops with at least one matching offer, best first. Empty: show nothing. */
  readonly shops: readonly ShopTally[];
}

/**
 * The public domain of a variant's seller: the host of seller.url, unless that host is a
 * myshopify.com domain. null when there is none. Never resolved by a request.
 */
export function sellerDomain(variant: Variant | undefined): string | null {
  const url = variant?.seller?.url;
  if (url === undefined) return null;
  const host = new URL(url).hostname;
  return host.endsWith(INTERNAL_SUFFIX) ? null : host;
}

/** One offer as the tally counts it. */
interface CountedOffer {
  readonly variant: Variant;
  readonly shop: ShopDomain | undefined;
  readonly matching: boolean;
  readonly confirmed: boolean;
  /** Confirmed with a deferred ships-to check. */
  readonly pendingShipping: boolean;
}

/**
 * Whether the catalog's structured availability allows the offer: false only for
 * Variant.available false. "unknown" stays countable (matching by constraints).
 */
function available(variant: Variant): boolean {
  return variant.available !== false;
}

/** One offer as the tally counts it, from its checks and availability. */
function counted(
  variant: Variant,
  shop: ShopDomain | undefined,
  checks: readonly ConstraintCheck[],
  inStock: boolean,
): CountedOffer {
  const matching = inStock && !checks.some((check) => check.status === "unmet");
  const confirmed =
    matching && checks.every((check) => check.status === "met" || check.status === "deferred");
  return {
    variant,
    shop,
    matching,
    confirmed,
    pendingShipping: confirmed && checks.some((check) => check.status === "deferred"),
  };
}

/** Sanitized seller name on one line, capped at SHOP_NAME_MAX, or null when empty. */
function sellerName(variant: Variant, redact: (text: string) => string): string | null {
  const raw = variant.seller?.name;
  return raw === undefined ? null : untrustedLine(raw, redact, SHOP_NAME_MAX);
}

/**
 * Case-insensitive code point order, then plain code point order, so the ranking does not
 * depend on the runtime's locale.
 */
function compareText(a: string, b: string): number {
  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();
  if (lowerA !== lowerB) return lowerA < lowerB ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Ranks shops by matching offers, then confirmed offers, then display name (the name, else
 * the public domain, else the shop), then the shop. Offers without a shop are not counted.
 * The first name and public domain seen for a shop are kept.
 */
function rank(
  offers: Iterable<CountedOffer>,
  offersChecked: number,
  n: number,
  redact: (text: string) => string,
): TopShops {
  const shops = new Map<ShopDomain, { -readonly [K in keyof ShopTally]: ShopTally[K] }>();
  for (const offer of offers) {
    if (offer.shop === undefined) continue;
    const tally = shops.get(offer.shop) ?? {
      shop: offer.shop,
      name: null,
      domain: null,
      matching: 0,
      confirmed: 0,
      pendingShipping: false,
    };
    tally.name ??= sellerName(offer.variant, redact);
    tally.domain ??= sellerDomain(offer.variant);
    if (offer.matching) tally.matching += 1;
    if (offer.confirmed) tally.confirmed += 1;
    if (offer.pendingShipping) tally.pendingShipping = true;
    shops.set(offer.shop, tally);
  }
  const label = (tally: ShopTally): string => tally.name ?? tally.domain ?? tally.shop;
  const limit = Number.isInteger(n) && n > 0 ? n : 0;
  const ranked = [...shops.values()]
    .filter((tally) => tally.matching > 0)
    .sort(
      (a, b) =>
        b.matching - a.matching ||
        b.confirmed - a.confirmed ||
        compareText(label(a), label(b)) ||
        compareText(a.shop, b.shop),
    )
    .slice(0, limit)
    .map((tally): ShopTally => ({ ...tally }));
  return { offersChecked, shops: ranked };
}

/**
 * The top n shops of a run, from every distinct offer its search and get_product results
 * returned (session state only). An offer matches when checkConstraints, with what the
 * session knows about it, finds no "unmet" check and the offer is not unavailable
 * (Variant.available false, or out of stock reported by the store's message code in this
 * run; never from text). It is confirmed when it matches and every check is "met" or
 * "deferred". Unavailable offers still count in offersChecked. Each offer counts for the
 * shop it was first bound to. Seller names have every
 * continue_url revealed in the run redacted. Deterministic for the same session state.
 * Throws for a SessionState not made by createSession.
 */
export function topShops(session: SessionState, n: number = TOP_SHOPS_DEFAULT): TopShops {
  const state = sessionInternals(session);
  const offers: CountedOffer[] = [];
  for (const [id, seen] of state.variants) {
    const shop = state.seenVariants.get(id);
    const checks =
      shop === undefined
        ? []
        : checkConstraints(
            session.constraints,
            seen.product,
            seen.variant,
            shop,
            factsOf(state, session, id),
          ).checks;
    offers.push(
      counted(seen.variant, shop, checks, available(seen.variant) && !state.outOfStock.has(id)),
    );
  }
  return rank(offers, state.variants.size, n, (text) => redactSecrets(state, text));
}

/**
 * The top n shops of catalog results checked against no constraints (`tote search`, browse
 * mode): every distinct offer with a shop matches and is confirmed, unless the catalog
 * reports it unavailable (Variant.available false). Offers repeated across products or
 * pages count once, with their first record. tote web's browse page mirrors this rule in
 * web/app.js (browseTally).
 */
export function topShopsOf(products: readonly Product[], n: number = TOP_SHOPS_DEFAULT): TopShops {
  const offers = new Map<string, CountedOffer>();
  for (const product of products) {
    for (const variant of product.variants) {
      if (offers.has(variant.id)) continue;
      offers.set(variant.id, counted(variant, variant.shop, [], available(variant)));
    }
  }
  return rank(offers.values(), offers.size, n, (text) => text);
}
