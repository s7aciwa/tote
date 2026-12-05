/**
 * @tote/core/testing: fakes for tests only. Lint forbids importing this entry from any
 * src/ directory (ADR-001 decision 2).
 *
 * Fakes for types with a public parser (ShopDomain, ids, BuyerIp) run that parser and
 * throw on input it refuses, so a test never holds a value production code could not.
 * Fakes for response-only types (UntrustedText, ContinueUrl, CheckoutId) mint directly,
 * since only core's response parser creates those in production.
 */
import type {
  AuthTier,
  ParseError,
  Result,
  BuyerIp,
  CartId,
  CartRef,
  CheckoutId,
  ContinueUrl,
  ProductId,
  ShopDomain,
  UcpClient,
  UntrustedText,
  VariantId,
} from "./index.js";

import { mintCartRef } from "./cartref.js";
import { parseCheckoutId } from "./parsers.js";
import { createRedacted } from "./redacted.js";
import { makeUntrustedText } from "./untrusted.js";
import {
  parseBuyerIp,
  parseCartId,
  parseProductId,
  parseShopDomain,
  parseVariantId,
} from "./index.js";

/** Returns the parsed value, or throws an Error with the parser's fixed message. */
function orThrow<T>(result: Result<T, ParseError>): T {
  if (!result.ok) throw new Error(`fake refused: ${result.error.message}`);
  return result.value;
}

/** UntrustedText holding text as is. readUntrustedText returns it sanitized. */
export function fakeUntrustedText(text: string): UntrustedText {
  return makeUntrustedText(text, "description");
}

/** A ShopDomain through parseShopDomain. Throws if the parser refuses it. */
export function fakeShopDomain(domain: string): ShopDomain {
  return orThrow(parseShopDomain(domain));
}

/** A ProductId through parseProductId. Throws if the parser refuses it. */
export function fakeProductId(id: string): ProductId {
  return orThrow(parseProductId(id));
}

/** A VariantId through parseVariantId. Throws if the parser refuses it. */
export function fakeVariantId(id: string): VariantId {
  return orThrow(parseVariantId(id));
}

/** A CartId through parseCartId. Throws if the parser refuses it. */
export function fakeCartId(id: string): CartId {
  return orThrow(parseCartId(id));
}

/** A BuyerIp through parseBuyerIp. Throws if the parser refuses it. */
export function fakeBuyerIp(ip: string): BuyerIp {
  return orThrow(parseBuyerIp(ip));
}

/**
 * A redacted ContinueUrl. Throws unless url is an https URL on the host example.invalid,
 * the host fixtures use (ADR-001 decision 10), so no real buyer URL enters a test.
 * Userinfo and an explicit port are refused too.
 */
export function fakeContinueUrl(url: string): ContinueUrl {
  const parsed = URL.parse(url);
  if (
    parsed === null ||
    parsed.protocol !== "https:" ||
    parsed.hostname !== "example.invalid" ||
    parsed.port !== "" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    throw new Error("fake refused: a fake continue URL must be https://example.invalid/...");
  }
  return createRedacted(url) as ContinueUrl;
}

/**
 * A redacted CheckoutId, for example "gid://shopify/Checkout/abc123?key=redacted".
 * Throws unless core's checkout id parser accepts it: the prefix "gid://shopify/Checkout/",
 * a token of letters, digits, "_" or "-", and an optional "?key=" token.
 */
export function fakeCheckoutId(id: string): CheckoutId {
  try {
    return parseCheckoutId(id);
  } catch {
    throw new Error("fake refused: a fake checkout id must be a Shopify checkout GID");
  }
}

/**
 * A well-formed CartRef that no registry knows, for tests of invented or stale refs. To get
 * a ref that resolves, put a fakeCartId into createCartRefRegistry().
 */
export function fakeCartRef(): CartRef {
  return mintCartRef();
}

/** Method implementations for a fake UcpClient. Every method is optional. */
export type FakeUcpClientHandlers = Partial<Omit<UcpClient, "tier">>;

/** A method that rejects with an Error naming it. */
function unhandled(method: keyof FakeUcpClientHandlers): () => Promise<never> {
  return () => Promise.reject(new Error(`fakeUcpClient: no handler for ${method}`));
}

/**
 * A UcpClient that calls the given handlers. A method without a handler rejects with an
 * Error that names the method, so a test fails loudly on a call it did not expect.
 * No network, no policy: for agent and surface tests only. Core's own tests use
 * createUcpClient with an offline config and a FixtureTransport.
 */
export function fakeUcpClient(
  handlers: FakeUcpClientHandlers,
  tier: AuthTier = "anonymous",
): UcpClient {
  return {
    tier,
    searchCatalog: handlers.searchCatalog ?? unhandled("searchCatalog"),
    lookupCatalog: handlers.lookupCatalog ?? unhandled("lookupCatalog"),
    getProduct: handlers.getProduct ?? unhandled("getProduct"),
    createCart: handlers.createCart ?? unhandled("createCart"),
    getCart: handlers.getCart ?? unhandled("getCart"),
    updateCart: handlers.updateCart ?? unhandled("updateCart"),
    cancelCart: handlers.cancelCart ?? unhandled("cancelCart"),
    createCheckout: handlers.createCheckout ?? unhandled("createCheckout"),
    getCheckout: handlers.getCheckout ?? unhandled("getCheckout"),
    updateCheckout: handlers.updateCheckout ?? unhandled("updateCheckout"),
    cancelCheckout: handlers.cancelCheckout ?? unhandled("cancelCheckout"),
  };
}
