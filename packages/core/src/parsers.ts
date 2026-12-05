import { isIP } from "node:net";
import { UcpError } from "./errors.js";
import type {
  BuyerIp,
  CartId,
  CheckoutId,
  CountryCode,
  Money,
  ProductId,
  Secret,
  ShopDomain,
  VariantId,
} from "./index.js";
import { isPublicIpAddress } from "./ip.js";
import { isRecord } from "./json.js";
import { money } from "./money.js";
import { createRedacted, createSecret, isRedacted, registerIdSecret } from "./redacted.js";

function invalid(message: string, hint: string): UcpError {
  return new UcpError("invalid_input", { message, hint });
}

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME = new RegExp(`^${LABEL}(?:\\.${LABEL})+$`);

/**
 * Parses a store hostname such as "example.myshopify.com". Accepts only a bare lowercase
 * hostname with at least one dot: no scheme, port, path, userinfo, trailing dot or IP
 * literal (ADR-001 decision 9).
 */
export function parseShopDomain(input: unknown): ShopDomain {
  const hint = 'Use a bare lowercase hostname such as "example.myshopify.com".';
  if (typeof input !== "string" || input.length > 253 || !HOSTNAME.test(input)) {
    throw invalid("The shop domain is not a bare lowercase hostname.", hint);
  }
  const tld = input.slice(input.lastIndexOf(".") + 1);
  if (/^[0-9]+$/.test(tld) || isIP(input) !== 0) {
    throw invalid("The shop domain is an IP address, not a hostname.", hint);
  }
  return input as ShopDomain;
}

/**
 * Parses the buyer's public IP address. Refuses loopback, private, link-local, unspecified,
 * multicast and reserved addresses, since none of them is a buyer's public address.
 */
export function parseBuyerIp(input: unknown): BuyerIp {
  if (typeof input !== "string" || !isPublicIpAddress(input)) {
    throw invalid(
      "The buyer IP is not a public IPv4 or IPv6 address.",
      "Set TOTE_BUYER_IP to your own current public IP address.",
    );
  }
  return input as BuyerIp;
}

/** Parses an ISO 3166-1 alpha-2 country code such as "PL". Uppercase only. */
export function parseCountryCode(input: unknown): CountryCode {
  if (typeof input !== "string" || !/^[A-Z]{2}$/.test(input)) {
    throw invalid(
      "The country code is not two uppercase letters.",
      'Use an ISO 3166-1 alpha-2 code such as "PL".',
    );
  }
  return input as CountryCode;
}

const PRODUCT_ID = /^gid:\/\/shopify\/(?:p|Product)\/[A-Za-z0-9_-]{1,100}$/;
const VARIANT_ID = /^gid:\/\/shopify\/ProductVariant\/[0-9]{1,30}$/;

/**
 * Parses a Shopify product GID. Global Catalog uses "gid://shopify/p/{upid}"; shops use
 * "gid://shopify/Product/{id}".
 */
export function parseProductId(input: unknown): ProductId {
  if (typeof input !== "string" || !PRODUCT_ID.test(input)) {
    throw invalid(
      "The product id is not a Shopify product GID.",
      'Use an id returned by a catalog result, such as "gid://shopify/p/7f3a2b8c1d9e".',
    );
  }
  return input as ProductId;
}

/** Parses a Shopify product variant GID, for example "gid://shopify/ProductVariant/987". */
export function parseVariantId(input: unknown): VariantId {
  if (typeof input !== "string" || !VARIANT_ID.test(input)) {
    throw invalid(
      "The variant id is not a Shopify product variant GID.",
      "Use a variant id returned by a catalog result.",
    );
  }
  return input as VariantId;
}

/**
 * Cart GIDs, narrowed from the Cart MCP examples
 * (https://shopify.dev/docs/agents/carts-and-checkout/cart-mcp, fetched 2026-11-12), which
 * use "gid://shopify/Cart/cart_abc123": the prefix "gid://shopify/Cart/", a token of 1 to
 * 256 letters, digits, "_" or "-", and an optional "?key=" part with a token of the same
 * charset. The docs show no key on cart ids; Shopify Storefront cart ids carry one, and a
 * cart id with a key is a capability (lead decision, T-04), so the whole id is redacted.
 */
const CART_ID = /^gid:\/\/shopify\/Cart\/[A-Za-z0-9_-]{1,256}(?:\?key=[A-Za-z0-9_-]{1,256})?$/;

/**
 * Checkout GIDs as documented on the Checkout MCP page
 * (https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp, fetched 2026-11-12):
 * "gid://shopify/Checkout/abc123?key=xyz789". The key is optional here, with the same
 * charset rules as cart ids.
 */
const CHECKOUT_ID =
  /^gid:\/\/shopify\/Checkout\/[A-Za-z0-9_-]{1,256}(?:\?key=[A-Za-z0-9_-]{1,256})?$/;

/**
 * Parses a Shopify cart GID, for example "gid://shopify/Cart/cart_abc123", into a redacted
 * CartId registered with the log scrubber, together with its "?key=" value
 * (registerIdSecret).
 */
export function parseCartId(input: unknown): CartId {
  if (typeof input !== "string" || !CART_ID.test(input)) {
    throw invalid(
      "The cart id is not a Shopify cart GID.",
      "Use a cart id returned by create_cart.",
    );
  }
  registerIdSecret(input);
  return createRedacted(input) as CartId;
}

/**
 * Parses a checkout GID from a UCP response into a redacted CheckoutId registered with the
 * log scrubber, together with its "?key=" value (registerIdSecret). Internal: CheckoutId has no public parser (ADR-001 decision 2).
 */
export function parseCheckoutId(input: unknown): CheckoutId {
  if (typeof input !== "string" || !CHECKOUT_ID.test(input)) {
    throw new UcpError("invalid_response", {
      message: "The checkout id is not a Shopify checkout GID.",
    });
  }
  registerIdSecret(input);
  return createRedacted(input) as CheckoutId;
}

/** The wire value of a core-minted CartId. Refuses anything core did not mint. */
export function revealCartId(id: unknown): string {
  const value = isRedacted(id) ? (id as CartId).reveal() : undefined;
  if (value === undefined || !CART_ID.test(value)) {
    throw invalid(
      "The cart id is not a CartId from core.",
      "Use a cart id returned by create_cart.",
    );
  }
  return value;
}

/** The wire value of a core-minted CheckoutId. Refuses anything core did not mint. */
export function revealCheckoutId(id: unknown): string {
  const value = isRedacted(id) ? (id as CheckoutId).reveal() : undefined;
  if (value === undefined || !CHECKOUT_ID.test(value)) {
    throw invalid(
      "The checkout id is not a CheckoutId from core.",
      "Use a checkout id returned by create_checkout.",
    );
  }
  return value;
}

/**
 * Wraps a credential read from the environment as a Secret, registered with the log
 * scrubber. Refuses anything but a non-empty string.
 */
export function parseSecret(input: unknown): Secret {
  if (typeof input !== "string") {
    throw invalid("A secret must be a non-empty string.", "Set the variable in .env.");
  }
  return createSecret(input);
}

/**
 * Parses { amount, currency } from config or tool input into Money (ADR-001 decision 6).
 * Checks the shape at runtime, since callers may build it from untyped input.
 */
export function parseMoneyInput(input: unknown): Money {
  const amount = isRecord(input) ? input["amount"] : undefined;
  const currency = isRecord(input) ? input["currency"] : undefined;
  if (typeof amount !== "string" || typeof currency !== "string") {
    throw invalid(
      "A money value needs a string amount and a string currency.",
      'Use { amount: "200.00", currency: "USD" }.',
    );
  }
  return money(amount, currency);
}

/** Runs a parser and returns undefined instead of throwing. Internal to core. */
export function tryParse<T>(parser: (input: unknown) => T, input: unknown): T | undefined {
  try {
    return parser(input);
  } catch {
    return undefined;
  }
}
