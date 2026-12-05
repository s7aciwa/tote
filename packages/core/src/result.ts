import type { ParseError, ParseTarget, Result } from "./index.js";

/**
 * Fixed message and hint per parse target. They never contain the input, which may be
 * untrusted text or a secret (ADR-001 decision 2).
 */
const PARSE_ERRORS: Readonly<Record<ParseTarget, { message: string; hint: string }>> = {
  ShopDomain: {
    message: "The shop domain is not a bare lowercase hostname.",
    hint: 'Use a hostname such as "example.myshopify.com", with no scheme, port or path.',
  },
  ProductId: {
    message: "The product id is not a Shopify product GID.",
    hint: 'Use an id returned by a catalog result, such as "gid://shopify/p/7f3a2b8c1d9e".',
  },
  VariantId: {
    message: "The variant id is not a Shopify product variant GID.",
    hint: 'Use a variant id returned by a catalog result, such as "gid://shopify/ProductVariant/987".',
  },
  CartId: {
    message: "The cart id is not a Shopify cart GID.",
    hint: "Use a cart id returned by create_cart.",
  },
  CountryCode: {
    message: "The country code is not two uppercase letters.",
    hint: 'Use an ISO 3166-1 alpha-2 code such as "PL".',
  },
  BuyerIp: {
    message: "The buyer IP is not a public IPv4 or IPv6 address.",
    hint: "Set TOTE_BUYER_IP to your own current public IP address.",
  },
  Secret: {
    message: "The secret is not a non-empty string.",
    hint: "Set the variable in .env.",
  },
  Money: {
    message: "The money value is not a valid amount in a known currency.",
    hint: 'Use a non-negative decimal with at most the currency\'s decimals, such as { amount: "200.00", currency: "USD" }.',
  },
};

/** The ParseError for a target. Same object shape every time, never built from input. */
export function parseError(target: ParseTarget): ParseError {
  const { message, hint } = PARSE_ERRORS[target];
  return { code: "invalid_input", target, message, hint };
}

/**
 * Runs one of core's throwing parsers and returns a Result. Any throw becomes the fixed
 * ParseError for the target, so the input never reaches the error.
 */
export function parseWith<T>(
  target: ParseTarget,
  parser: (input: unknown) => T,
  input: unknown,
): Result<T, ParseError> {
  try {
    return { ok: true, value: parser(input) };
  } catch {
    return { ok: false, error: parseError(target) };
  }
}
