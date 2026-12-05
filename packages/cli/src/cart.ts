/**
 * Browse carts of `tote web` (T-25): the buyer picks offers on Browse cards and Tote creates
 * one merchant cart per shop with exactly those lines, without a model. The merchant's own
 * continue_url (Cart MCP create_cart, https://shopify.dev/docs/agents/carts-and-checkout/cart-mcp)
 * is the only link Tote hands over; Tote never builds cart permalinks.
 * - Only offers that api/browse returned in this process can go in a cart: OfferRegistry
 *   remembers each offer's variant id and shop (ids only, in memory, never written anywhere).
 * - Quantities are whole numbers from 1 to 10, as core accepts them.
 */
import {
  UcpError,
  type BuyerContext,
  type CartLine,
  type ContinueUrl,
  type CountryCode,
  type ShopDomain,
  type UcpClient,
  type VariantId,
} from "@tote/core";
import type { CardView } from "./cards.js";
import { CONFIG_CODES, errorDetail } from "./io.js";

/** Most distinct lines in one browse cart. */
export const MAX_CART_LINES = 10;

/** Smallest and largest quantity of one line, as core accepts it (LineQuantityRange). */
export const MIN_LINE_QUANTITY = 1;
export const MAX_LINE_QUANTITY = 10;

/** Most offers OfferRegistry remembers. The oldest are forgotten first. */
export const MAX_REGISTERED_OFFERS = 5000;

/** api/cart allows this many requests per CART_RATE_WINDOW_MS. */
export const CART_RATE_MAX = 10;
export const CART_RATE_WINDOW_MS = 60_000;

/** A browse cart request refused or failed, with an HTTP status and fixed Tote text. */
export class CartError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "CartError";
    this.status = status;
  }
}

/** One cart to create: lines of offers from one shop, checked against OfferRegistry. */
export interface BrowseCartRequest {
  readonly shop: ShopDomain;
  readonly lines: readonly CartLine[];
}

interface Offer {
  readonly variantId: VariantId;
  /** null when api/browse returned the same variant id with two different shops. */
  readonly shop: ShopDomain | null;
}

/**
 * The offers api/browse returned in this process: variant id and shop, nothing else. A
 * variant seen with two shops is refused from then on, as the agent does (rebound variant).
 */
export class OfferRegistry {
  private readonly offers = new Map<string, Offer>();
  private readonly max: number;

  constructor(max = MAX_REGISTERED_OFFERS) {
    this.max = max;
  }

  /** Remembers every offer of these cards that names a shop. */
  record(cards: readonly CardView[]): void {
    for (const card of cards) {
      for (const variant of card.variants) {
        if (variant.shop === null) continue;
        const known = this.offers.get(variant.variantId);
        const shop = known === undefined || known.shop === variant.shop ? variant.shop : null;
        // Delete first, so a variant seen again counts as new for eviction.
        this.offers.delete(variant.variantId);
        this.offers.set(variant.variantId, { variantId: variant.variantId, shop });
      }
    }
    while (this.offers.size > this.max) {
      const oldest = this.offers.keys().next();
      if (oldest.done === true) break;
      this.offers.delete(oldest.value);
    }
  }

  /** The offer api/browse returned under this variant id, or undefined. */
  get(variantId: string): Offer | undefined {
    return this.offers.get(variantId);
  }

  /** How many offers are remembered. */
  get size(): number {
    return this.offers.size;
  }
}

/** A field of a parsed JSON object, or undefined. Own properties only. */
function own(value: unknown, name: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  const found: unknown = Object.getOwnPropertyDescriptor(value, name)?.value;
  return found;
}

const NOT_FOUND_HERE =
  "Tote can only add products that Browse found on this page. Search again and add them from the results.";

/**
 * Checks a browse cart request from the page: { shop, lines: [{ variantId, quantity }] }.
 * Every variant must be one api/browse returned with this shop. Throws CartError: 400 for a
 * malformed request or quantity, 403 for an offer not in the registry or of another shop.
 */
export function parseCartRequest(body: unknown, registry: OfferRegistry): BrowseCartRequest {
  const shop = own(body, "shop");
  const value = own(body, "lines");
  const rawLines: readonly unknown[] | undefined = Array.isArray(value) ? value : undefined;
  if (typeof shop !== "string" || rawLines === undefined) {
    throw new CartError(400, "The cart request is not valid. Reload the page and try again.");
  }
  if (rawLines.length === 0) throw new CartError(400, "The cart is empty.");
  if (rawLines.length > MAX_CART_LINES) {
    throw new CartError(
      400,
      `A cart holds at most ${String(MAX_CART_LINES)} different products. Remove some first.`,
    );
  }
  let cartShop: ShopDomain | undefined;
  const lines: CartLine[] = [];
  for (const raw of rawLines) {
    const variantId = own(raw, "variantId");
    const quantity = own(raw, "quantity");
    if (typeof variantId !== "string") {
      throw new CartError(400, "The cart request is not valid. Reload the page and try again.");
    }
    if (
      typeof quantity !== "number" ||
      !Number.isInteger(quantity) ||
      quantity < MIN_LINE_QUANTITY ||
      quantity > MAX_LINE_QUANTITY
    ) {
      throw new CartError(
        400,
        `Each quantity must be a whole number from ${String(MIN_LINE_QUANTITY)} to ${String(MAX_LINE_QUANTITY)}.`,
      );
    }
    const offer = registry.get(variantId);
    if (offer?.shop === null || offer?.shop === undefined || offer.shop !== shop) {
      throw new CartError(403, NOT_FOUND_HERE);
    }
    if (lines.some((line) => line.variantId === offer.variantId)) {
      throw new CartError(400, "The same product is in the cart twice. Reload the page.");
    }
    cartShop = offer.shop;
    lines.push({ variantId: offer.variantId, quantity });
  }
  if (cartShop === undefined) throw new CartError(400, "The cart is empty.");
  return { shop: cartShop, lines };
}

/**
 * A sliding window of request times: take() says whether one more request fits in the
 * window and records it if so.
 */
export class RateWindow {
  private readonly times: number[] = [];
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(max: number, windowMs: number, now: () => number = Date.now) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Records a request and returns 0, or returns the milliseconds until one fits. */
  take(): number {
    const now = this.now();
    while (this.times.length > 0 && (this.times[0] ?? now) <= now - this.windowMs) {
      this.times.shift();
    }
    if (this.times.length >= this.max) {
      return Math.max(1, (this.times[0] ?? now) + this.windowMs - now);
    }
    this.times.push(now);
    return 0;
  }
}

/** Whether the cart holds exactly the requested lines, in any order. */
function sameLines(wanted: readonly CartLine[], got: readonly CartLine[]): boolean {
  return (
    wanted.length === got.length &&
    wanted.every((line) =>
      got.some((other) => other.variantId === line.variantId && other.quantity === line.quantity),
    )
  );
}

/** What createBrowseCart needs besides the client and the request. */
export interface BrowseCartOptions {
  /** The buyer from TOTE_BUYER_IP or --buyer-ip, as in tote ask. */
  readonly buyer?: BuyerContext;
  /** The delivery country from TOTE_SHIPS_TO or --ships-to, sent as the cart context. */
  readonly shipTo?: CountryCode;
  readonly signal?: AbortSignal;
}

/**
 * Creates one merchant cart with exactly the requested lines and returns its continue_url.
 * A cart with other lines or quantities than requested (for example an item out of stock)
 * is cancelled and refused. Core errors become CartError with core's fixed message and
 * hint (no merchant text): 429 for a rate limit, 400 for configuration or input, 502
 * otherwise. The returned URL is a buyer secret: the caller hands it to the page only.
 */
export async function createBrowseCart(
  client: UcpClient,
  request: BrowseCartRequest,
  options: BrowseCartOptions = {},
): Promise<ContinueUrl> {
  const buyer = options.buyer !== undefined ? { buyer: options.buyer } : {};
  let cart;
  try {
    cart = await client.createCart(
      request.shop,
      options.shipTo !== undefined
        ? { lines: request.lines, context: { shipToCountry: options.shipTo } }
        : { lines: request.lines },
      { ...buyer, ...(options.signal !== undefined ? { signal: options.signal } : {}) },
    );
  } catch (error) {
    if (!(error instanceof UcpError)) throw error;
    const status =
      error.code === "rate_limited"
        ? 429
        : CONFIG_CODES.has(error.code) || error.code === "buyer_ip_required"
          ? 400
          : 502;
    throw new CartError(status, errorDetail(error));
  }
  if (!sameLines(request.lines, cart.lines)) {
    const refused = cart;
    await client.cancelCart(refused.shop, refused.id, buyer).catch(() => undefined);
    throw new CartError(
      502,
      "The store did not take every product and quantity you picked (for example one is out of stock), so Tote cancelled that cart. Change the cart and try again.",
    );
  }
  if (cart.continueUrl === undefined) {
    throw new CartError(
      502,
      "The store created the cart but sent no link to it. Try again later or pick another shop.",
    );
  }
  return cart.continueUrl;
}
