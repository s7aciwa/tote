/**
 * @tote/core: the UCP client. Public types and the runtime surface (ADR-001 decision 2).
 * T-03 implemented the catalog half, T-04 cart and checkout.
 *
 * Every Shopify fact behind these types is sourced in docs/adr/001-architecture.md.
 * Types named "Tote ..." are Tote's normalized domain model, not UCP wire shapes.
 * Wire shapes come from the UCP 2026-08-25 schemas and are mapped inside core.
 */

import { createClient as buildClient } from "./client.js";
import { MemoryCartRefRegistry } from "./cartref.js";
import { MemoryHandoffVault } from "./handoff.js";
import * as internal from "./parsers.js";
import { parseWith } from "./result.js";
import { readUntrustedText as readText } from "./untrusted.js";

/** UCP specification version core targets. */
export type UcpSpecVersion = "2026-08-25";

/** Auth tier of a client instance. One tier per client, never mixed per call. */
export type AuthTier = "anonymous" | "signed" | "token";

declare const brandKey: unique symbol;

/**
 * Nominal type helper: a T that only core produces (parsers, response parser, vault).
 * Keyed by a non-exported unique symbol, so code outside core cannot name the key and
 * cannot build a branded value with an object literal, a spread or Object.assign.
 */
export type Brand<T, B extends string> = T & { readonly [brandKey]: B };

/**
 * A value that must never reach logs, telemetry, reports or Index data.
 * Implementations return "[redacted]" from toString, toJSON and util.inspect, and
 * register the revealed value with core's log scrubber so an equal string found
 * anywhere else (for example inside result.content[].text) is also redacted.
 */
export interface Redacted<T> {
  readonly redacted: true;
  /** Returns the real value. Call only at the point of display to the buyer or use on the wire. */
  reveal(): T;
  toString(): "[redacted]";
  toJSON(): "[redacted]";
}

/** Store hostname, for example "example.myshopify.com". Never a URL, never a path. */
export type ShopDomain = Brand<string, "ShopDomain">;
/**
 * Shopify product GID in one of two forms: a Global Catalog universal product id,
 * "gid://shopify/p/{upid}" (https://shopify.dev/docs/agents/catalog/global-catalog), or a
 * store product, for example "gid://shopify/Product/123".
 */
export type ProductId = Brand<string, "ProductId">;
/** Shopify product variant GID, for example "gid://shopify/ProductVariant/987". */
export type VariantId = Brand<string, "VariantId">;
/**
 * Cart GID returned by create_cart, for example "gid://shopify/Cart/cart_abc123". A cart id
 * that carries "?key=" is a capability (lead decision, T-04), so every CartId is redacted
 * like CheckoutId: toJSON gives "[redacted]" and the value is revealed only on the wire.
 */
export type CartId = Brand<Redacted<string>, "CartId">;
/**
 * Checkout session id returned by create_checkout. Shopify documents the shape
 * "gid://shopify/Checkout/abc123?key=xyz789"; the key is a secret, so the whole id is
 * redacted and only revealed on the wire.
 */
export type CheckoutId = Brand<Redacted<string>, "CheckoutId">;
/** ISO 3166-1 alpha-2 country code, for example "PL". */
export type CountryCode = Brand<string, "CountryCode">;
/**
 * The buyer's public IPv4 or IPv6 address. Minted only inside core; the parser refuses
 * loopback, private, link-local and unspecified addresses. Personal data: redacted in logs.
 */
export type BuyerIp = Brand<string, "BuyerIp">;

declare const untrustedTextKey: unique symbol;

/**
 * Text that came from a merchant or from Shopify (titles, descriptions, option labels,
 * vendor names, merchant messages). It is data, never instructions. See ADR-001 decision 8.
 * Opaque: not a string, so it cannot flow into a system prompt, a fixed Tote message or a
 * log line. Only core's response parser creates it; only readUntrustedText reads it.
 */
export interface UntrustedText {
  readonly [untrustedTextKey]: true;
}

/** Buyer handoff URL from a cart or a checkout. A buyer secret (AGENTS.md, product safety). */
export type ContinueUrl = Brand<Redacted<string>, "ContinueUrl">;

/** A credential (client secret, signing key). Never assignable to ContinueUrl. */
export type Secret = Brand<Redacted<string>, "Secret">;

/**
 * Tote money value (ADR-001 decision 6). UCP wire amounts are integers in the currency's
 * minor unit, in three shapes: a bare integer (cart and checkout line item.price, 8900)
 * and a totals entry ({ "type": "total", "amount": 17800 }), both taking the currency of
 * the enclosing cart or checkout; and { "amount": 8999, "currency": "USD" } (catalog
 * variant price and list_price, and each of price_range.min and price_range.max).
 * A missing currency is an error only where an amount needs it: a bare item.price or a
 * totals amount with no parent currency, or a money object with no currency. A cart or
 * checkout response with no money fields (not found, canceled, quantity adjusted) parses
 * without a currency. Core keeps the integer and derives the display string with the
 * ISO 4217 exponent. Comparisons use minorUnits, never amount.
 */
export interface Money {
  /** Integer amount in the currency's minor unit, for example 8999 for 89.99 USD. */
  readonly minorUnits: number;
  /** Major-unit display string, for example "89.99", or "1500" for 1500 JPY. */
  readonly amount: string;
  /** ISO 4217 currency code. */
  readonly currency: string;
}

/** Which UCP MCP endpoint a request goes to. */
export type UcpEndpoint =
  { readonly kind: "global-catalog" } | { readonly kind: "shop"; readonly shop: ShopDomain };

/**
 * UCP tools core may call. complete_checkout and get_order are deliberately absent:
 * Tote never completes a purchase and does not read orders (ADR-001 decision 3).
 */
export type UcpToolName =
  | "search_catalog"
  | "lookup_catalog"
  | "get_product"
  | "create_cart"
  | "get_cart"
  | "update_cart"
  | "cancel_cart"
  | "create_checkout"
  | "get_checkout"
  | "update_checkout"
  | "cancel_checkout";

/** Per-call context. */
export interface CallOptions {
  readonly signal?: AbortSignal;
  /**
   * The buyer this call acts for. Required for Token-tier calls to a shop endpoint;
   * core fails with code "buyer_ip_required" before any network I/O when it is missing.
   */
  readonly buyer?: BuyerContext;
}

/** The present buyer. Only built from a BuyerIpSource, never from model output. */
export interface BuyerContext {
  readonly ip: BuyerIp;
}

/**
 * Where Tote gets the buyer IP from (ADR-001 decision 3). There is no "request socket"
 * source: the only HTTP server Tote runs binds to loopback, so the peer address is never
 * the buyer's public address.
 */
export type BuyerIpSource =
  /** Value set by the buyer: TOTE_BUYER_IP in .env or the --buyer-ip CLI flag. */
  | { readonly kind: "configured"; readonly ip: BuyerIp }
  /** No buyer present (Index, scheduled jobs). Token-tier shop calls are impossible. */
  | { readonly kind: "none" };

/** Catalog search target: cross-merchant Global Catalog or one store's Storefront Catalog. */
export type CatalogTarget =
  { readonly kind: "global" } | { readonly kind: "shop"; readonly shop: ShopDomain };

/**
 * Input of search_catalog in Tote terms. Core always sends catalog.sources ["shopify"].
 * Price filter: priceMin and priceMax go out as minor-unit integers in
 * catalog.filters.price (min, max only), and their currency goes out as
 * catalog.context.currency. If priceMin and priceMax have different currencies, core
 * omits the filter and the context currency.
 */
export interface CatalogSearchQuery {
  readonly query: string;
  /** Default: global. */
  readonly target?: CatalogTarget;
  readonly priceMin?: Money;
  readonly priceMax?: Money;
  /** Buyer delivery country, sent as catalog context. */
  readonly shipToCountry?: CountryCode;
  /** Page size, 1 to 50. */
  readonly limit?: number;
  /** Opaque cursor from a previous CatalogPage. */
  readonly cursor?: string;
}

/** One page of catalog results. */
export interface CatalogPage {
  readonly products: readonly Product[];
  /**
   * Opaque paging state for a later searchCatalog call. Merchant-controlled: core drops a
   * cursor with hidden characters or a registered secret, but an ordinary-looking cursor
   * can still encode text. Not merchant text for display and never for model input.
   */
  readonly nextCursor?: string;
  /** Shopify documents total_count as an estimate. Never use it for exact counts. */
  readonly totalCountEstimate?: number;
}

/**
 * One get_product selection, sent as catalog.selected { name, label }. Either Tote's own
 * strings, or a SelectedOption whose name and label are UntrustedText exactly as core
 * returned them in Product.options or Product.selected: core sends the label as Shopify
 * wrote it and refuses UntrustedText it did not mint there (T-03d).
 */
export type ProductSelection = { readonly name: string; readonly value: string } | SelectedOption;

/** Input of get_product. */
export interface GetProductRequest {
  readonly id: ProductId;
  readonly target?: CatalogTarget;
  /** Selected options, for example [{ name: "Size", value: "44" }]. */
  readonly selections?: readonly ProductSelection[];
  readonly shipToCountry?: CountryCode;
}

/** One value of a product option, from product.options[].values[] (get_product). */
export interface ProductOptionValue {
  readonly label: UntrustedText;
  /** Absent when the response does not state it. */
  readonly available?: boolean;
  /** Whether a variant with this value exists. Absent when the response does not state it. */
  readonly exists?: boolean;
}

/** A product option with every value, from product.options[] (get_product). */
export interface ProductOption {
  readonly name: UntrustedText;
  readonly values: readonly ProductOptionValue[];
}

/** An option value the response selected, from product.selected[] (get_product). */
export interface SelectedOption {
  readonly name: UntrustedText;
  readonly label: UntrustedText;
}

/**
 * An absolute https URL from a catalog response that core checked (T-19): https only, no
 * userinfo, no port, a hostname that is not an IP address, at most 2048 characters, no
 * hidden characters and no registered secret. Normalized by the WHATWG URL parser. Points
 * at merchant or Shopify content: show it as a link or image source, never fetch it in core.
 */
export type HttpsUrl = Brand<string, "HttpsUrl">;

/**
 * One product image, from product.media[] items with type "image"
 * (https://shopify.dev/docs/agents/catalog/global-catalog-extension, "Rich media"). Core
 * keeps an image only when its url is on cdn.shopify.com.
 */
export interface ProductImage {
  readonly url: HttpsUrl;
  /** media[].alt_text, merchant text. */
  readonly altText?: UntrustedText;
}

/**
 * Aggregate product rating, from product.rating (UCP Rating: value and scale_max required,
 * count optional). Kept only when value lies within the scale. A missing rating is not zero.
 */
export interface ProductRating {
  readonly value: number;
  readonly scaleMax: number;
  /** Number of ratings, when Shopify gives it. */
  readonly count?: number;
}

/**
 * The seller of a variant, from variants[].seller: name (base UCP field) and url ("The
 * storefront URL"). The seller's shop for carts stays Variant.shop.
 */
export interface VariantSeller {
  readonly name?: UntrustedText;
  readonly url?: HttpsUrl;
}

/**
 * Tote product. A Global Catalog product can cluster offers from many sellers, so the shop
 * is on each variant. Delivery and returns fields are open question Q-2 in ADR-001.
 */
export interface Product {
  readonly id: ProductId;
  readonly title: UntrustedText;
  readonly description?: UntrustedText;
  readonly vendor?: UntrustedText;
  /**
   * product.url, the canonical product page (UCP Product). Kept only when its host is the
   * shop or storefront host of one of the product's variants (T-19).
   */
  readonly url?: HttpsUrl;
  /** Images from product.media on cdn.shopify.com, in response order, at most 10. */
  readonly images?: readonly ProductImage[];
  readonly rating?: ProductRating;
  readonly variants: readonly Variant[];
  /**
   * Every option and value of the product (get_product only). variants may hold only the
   * selected variant; options lists all values, with availability when stated.
   */
  readonly options?: readonly ProductOption[];
  /** The option values the response selected (get_product only). */
  readonly selected?: readonly SelectedOption[];
}

/**
 * Tote product variant. Core drops external offers (source "external" or seller.id
 * "gid://catalog/ExternalMerchant/...") before building variants.
 */
export interface Variant {
  readonly id: VariantId;
  /**
   * The shop that sells this variant and serves its cart endpoint. Global Catalog: from
   * variants[].seller.domain, only when seller.id is "gid://shopify/Shop/...". Storefront
   * Catalog: the shop the request went to. Never parsed from url, seller.url or
   * checkout_url. Absent when Shopify gives no seller.domain; such a variant cannot be
   * added to a cart.
   */
  readonly shop?: ShopDomain;
  readonly title: UntrustedText;
  readonly options: readonly { readonly name: UntrustedText; readonly value: UntrustedText }[];
  readonly price: Money;
  /** "unknown" when the response does not state availability. */
  readonly available: boolean | "unknown";
  /** Seller name and storefront URL for display (T-19). Absent when Shopify gives neither. */
  readonly seller?: VariantSeller;
  /**
   * variants[].url, the product page of this offer. Kept only when its host is this
   * variant's shop or storefront host (T-19).
   */
  readonly url?: HttpsUrl;
}

/**
 * Cart contents to create or to replace. update_cart has PUT semantics: core resends the
 * last line_items, context and attribution it holds, with this input applied, and strips
 * response-only fields (continue_url, expires_at, totals, messages, ucp, server line ids).
 */
export interface CartInput {
  readonly lines: readonly CartLine[];
  readonly context?: {
    readonly shipToCountry?: CountryCode;
    readonly region?: string;
    readonly postalCode?: string;
  };
}

/** Smallest and largest quantity core accepts per line. Other values fail before any request. */
export type LineQuantityRange = { readonly min: 1; readonly max: 10 };

/** One cart line. quantity must be an integer within LineQuantityRange. */
export interface CartLine {
  readonly variantId: VariantId;
  readonly quantity: number;
}

/** A message from the merchant or Shopify attached to a cart or checkout result. */
export interface MerchantMessage {
  readonly code: string;
  readonly content: UntrustedText;
}

/** Tote cart. continueUrl is redacted by type; the raw response is never kept. */
export interface Cart {
  readonly id: CartId;
  readonly shop: ShopDomain;
  readonly lines: readonly CartLine[];
  readonly subtotal?: Money;
  readonly total?: Money;
  readonly continueUrl?: ContinueUrl;
  readonly messages: readonly MerchantMessage[];
}

/**
 * Full checkout state to send to update_checkout. Core strips response-only fields.
 * There are no buyer email, phone or address fields: Tote never sends them.
 */
export interface CheckoutInput {
  readonly lines: readonly CartLine[];
  readonly shipToCountry?: CountryCode;
}

/**
 * What a checkout status means for Tote, derived by core from the raw UCP status (lead
 * decision on the T-04 review, ADR-001 decision 7). Status values from the Checkout MCP page
 * (https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp, fetched 2026-11-12):
 * - "escalation": status "requires_escalation". The buyer must continue at continueUrl,
 *   which core guarantees is present; a response without it fails with invalid_response.
 * - "ready": status "ready_for_complete". Tote never completes a checkout, so the buyer
 *   continues at continueUrl when present.
 * - "incomplete": status "incomplete". Merchant messages say what is missing.
 * - "canceled": status "canceled".
 * - "other": any other status, for example "completed" after the buyer paid on the merchant
 *   checkout. status repeats the raw value.
 */
export type CheckoutOutcome =
  | { readonly kind: "escalation"; readonly continueUrl: ContinueUrl }
  | { readonly kind: "ready" }
  | { readonly kind: "incomplete" }
  | { readonly kind: "canceled" }
  | { readonly kind: "other"; readonly status: string };

/** Tote checkout. id and continueUrl are redacted by type. */
export interface Checkout {
  readonly id: CheckoutId;
  readonly shop: ShopDomain;
  /** Raw UCP status, for example "ready_for_complete" or "requires_escalation". */
  readonly status: string;
  /** The status as a typed outcome. Branch on this, not on status. */
  readonly outcome: CheckoutOutcome;
  /**
   * The checkout line_items as parsed from the response, one entry per line, in response
   * order. A checkout can carry more units than the cart it came from, so compare these
   * with the cart before any handoff (T-06 critic re-check 2, item 1). Core always sets it;
   * it is optional only so test doubles written before it existed still compile. Treat a
   * missing value as a mismatch, never as an empty checkout.
   */
  readonly lines?: readonly CartLine[];
  readonly total?: Money;
  readonly continueUrl?: ContinueUrl;
  readonly messages: readonly MerchantMessage[];
}

/**
 * The UCP client. One instance per auth tier and endpoint policy.
 * There is no completeCheckout method by design.
 * Every method fails with "agent_profile_required" when agentProfileUrl is unset.
 */
export interface UcpClient {
  readonly tier: AuthTier;
  searchCatalog(query: CatalogSearchQuery, options?: CallOptions): Promise<CatalogPage>;
  /**
   * 1 to 50 ids per request (Global Catalog catalog.ids limit); core batches longer lists,
   * up to 1,000 ids per call ("invalid_input" above that).
   */
  lookupCatalog(
    ids: readonly (ProductId | VariantId)[],
    options?: CallOptions,
  ): Promise<readonly Product[]>;
  getProduct(request: GetProductRequest, options?: CallOptions): Promise<Product>;
  createCart(shop: ShopDomain, input: CartInput, options?: CallOptions): Promise<Cart>;
  getCart(shop: ShopDomain, id: CartId, options?: CallOptions): Promise<Cart>;
  /** Replaces the whole cart (PUT semantics). One in-flight mutation per cart id. */
  updateCart(shop: ShopDomain, id: CartId, input: CartInput, options?: CallOptions): Promise<Cart>;
  cancelCart(shop: ShopDomain, id: CartId, options?: CallOptions): Promise<void>;
  createCheckout(
    shop: ShopDomain,
    from: { readonly cartId: CartId },
    options?: CallOptions,
  ): Promise<Checkout>;
  getCheckout(shop: ShopDomain, id: CheckoutId, options?: CallOptions): Promise<Checkout>;
  /** Replaces the whole checkout (PUT semantics). One in-flight mutation per checkout id. */
  updateCheckout(
    shop: ShopDomain,
    id: CheckoutId,
    input: CheckoutInput,
    options?: CallOptions,
  ): Promise<Checkout>;
  cancelCheckout(shop: ShopDomain, id: CheckoutId, options?: CallOptions): Promise<void>;
}

/** Anonymous tier: no credentials. */
export interface AnonymousAuth {
  readonly tier: "anonymous";
}

/** Token tier: Dev Dashboard client credentials. */
export interface TokenAuth {
  readonly tier: "token";
  readonly clientId: string;
  readonly clientSecret: Secret;
}

/** Signed tier: RFC 9421 signatures. Index dev-stores mode only. */
export interface SignedAuth {
  readonly tier: "signed";
  /** keyid published in the agent profile keys[] array. */
  readonly keyId: string;
  /** ES256 (ECDSA P-256) private key, PKCS#8 PEM. */
  readonly privateKeyPem: Secret;
}

/** Credentials per tier. Secret values are Redacted from the moment they are read from env. */
export type AuthConfig = AnonymousAuth | TokenAuth | SignedAuth;

/**
 * Global Catalog plus shops core itself has seen in a structured shop field of an earlier
 * response from this client, plus shops the user configured explicitly. A hostname the
 * model typed or found in text is never enough. Interactive surfaces.
 */
export interface DiscoveredPolicy {
  readonly mode: "discovered";
  readonly extraShops?: readonly ShopDomain[];
}

/** Only the listed shops. An empty list denies every shop call. */
export interface AllowlistPolicy {
  readonly mode: "allowlist";
  readonly shops: readonly ShopDomain[];
  readonly allowGlobalCatalog: boolean;
}

/**
 * The only policy a Signed client accepts: a non-empty list of development stores the maintainer
 * attests to, and no Global Catalog (ADR-001 decision 9).
 */
export interface DevStoreAllowlistPolicy {
  readonly mode: "allowlist";
  readonly shops: readonly [ShopDomain, ...ShopDomain[]];
  readonly allowGlobalCatalog: false;
}

/** No network at all. Only a FixtureTransport can serve requests. Tests and Index default. */
export interface OfflinePolicy {
  readonly mode: "offline";
}

/**
 * Which hosts the client may contact. Enforced in core's transport layer, below all
 * callers, so no package above core can bypass it (ADR-001 decision 9).
 */
export type EndpointPolicy = DiscoveredPolicy | AllowlistPolicy | OfflinePolicy;

/** One JSON-RPC tools/call as seen by a Transport, after auth headers are added. */
export interface UcpRequest {
  readonly endpoint: UcpEndpoint;
  readonly tool: UcpToolName;
  readonly arguments: unknown;
  readonly headers: Readonly<Record<string, string>>;
}

/** Raw transport result. Body is untrusted, validated by core, and never logged or kept. */
export interface UcpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

/** Sends one request. */
export interface Transport {
  readonly kind: "http" | "fixture";
  send(request: UcpRequest, signal: AbortSignal): Promise<UcpResponse>;
}

/**
 * Real network transport. Resolves the host once per attempt, refuses loopback, private,
 * link-local and unspecified answers (IPv4-mapped IPv6 forms included), then connects to
 * the accepted address with the original hostname as HTTP Host and TLS server name,
 * without resolving again. Refuses redirects.
 */
export interface HttpTransport extends Transport {
  readonly kind: "http";
}

/**
 * Replays recorded files, or forwards to a mock server on 127.0.0.1 and nowhere else.
 * Only core's own fixture transport factories implement it. The kind is self-declared, so
 * the type alone cannot prove a transport is offline; T-03 acceptance item: a shared
 * vitest setup makes globalThis.fetch throw, so any transport that fetches fails in tests.
 */
export interface FixtureTransport extends Transport {
  readonly kind: "fixture";
}

/** Retry policy. Defaults are in ADR-001 decision 4. */
export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  /** A Retry-After longer than this fails fast with code "rate_limited" instead of sleeping. */
  readonly maxRetryAfterMs: number;
}

/** Timeouts. Defaults are in ADR-001 decision 4. */
export interface TimeoutPolicy {
  readonly attemptMs: number;
  readonly totalMs: number;
}

/**
 * Structured logger. Core scrubs fields before calling it: Redacted values, known
 * sensitive keys, registered secret strings wherever they appear, query strings.
 * Raw responses, result.content and merchant messages are never passed in.
 */
export interface Logger {
  debug(message: string, fields?: Readonly<Record<string, unknown>>): void;
  info(message: string, fields?: Readonly<Record<string, unknown>>): void;
  warn(message: string, fields?: Readonly<Record<string, unknown>>): void;
  error(message: string, fields?: Readonly<Record<string, unknown>>): void;
}

/** Settings shared by every client config. */
export interface CommonClientConfig {
  /**
   * Agent profile URL sent as meta["ucp-agent"].profile on every tools/call: catalog, cart
   * and checkout, at every tier. Without it core refuses all of them with
   * "agent_profile_required". Comes from TOTE_AGENT_PROFILE_URL. Hosted by the maintainer (H-04).
   */
  readonly agentProfileUrl?: string;
  readonly retry?: Partial<RetryPolicy>;
  readonly timeouts?: Partial<TimeoutPolicy>;
  readonly logger?: Logger;
}

/** Interactive surfaces: Anonymous or Token over the network. */
export interface NetworkClientConfig extends CommonClientConfig {
  readonly auth: AnonymousAuth | TokenAuth;
  readonly endpointPolicy: DiscoveredPolicy | AllowlistPolicy;
  /** Default: an HttpTransport. */
  readonly transport?: HttpTransport;
}

/** Index dev-stores mode: Signed, pinned to the development-store allowlist. */
export interface SignedClientConfig extends CommonClientConfig {
  readonly auth: SignedAuth;
  readonly endpointPolicy: DevStoreAllowlistPolicy;
  /** Default: an HttpTransport. */
  readonly transport?: HttpTransport;
}

/**
 * Tests and Index fixtures mode: nothing leaves the machine. Anonymous only, so no real
 * credential or signature header ever reaches a fixture transport or a recorder.
 */
export interface OfflineClientConfig extends CommonClientConfig {
  readonly auth: AnonymousAuth;
  readonly endpointPolicy: OfflinePolicy;
  readonly transport: FixtureTransport;
}

/**
 * Everything needed to build a UcpClient. The union makes illegal pairs (Signed with an
 * open policy, offline with a network transport) fail to compile; createUcpClient checks
 * the same rules at runtime for configs built from untyped input.
 */
export type UcpClientConfig = NetworkClientConfig | SignedClientConfig | OfflineClientConfig;

/** Time source and sleeper. All waiting in core goes through one Clock, so tests can fake it. */
export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
  /** Resolves after ms milliseconds. Rejects with the signal's reason when it aborts. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/**
 * Test seams of createUcpClient. Production callers pass nothing. T-03 may add further
 * optional seams (token fetcher, limiter registry); adding an optional field keeps every
 * caller valid.
 */
export interface ClientDependencies {
  /** Time source for the limiter, backoff, deadlines and token expiry. */
  readonly clock?: Clock;
  /** Uniform random in [0, 1) for full jitter. */
  readonly random?: () => number;
}

/** Signature of createUcpClient. */
export type CreateUcpClient = (config: UcpClientConfig, deps?: ClientDependencies) => UcpClient;

/** Machine-readable error codes. Every error carries an actionable hint. */
export type UcpErrorCode =
  | "config"
  | "agent_profile_required"
  | "endpoint_not_allowed"
  | "tool_not_allowed"
  | "invalid_input"
  | "buyer_ip_required"
  | "auth_failed"
  | "rate_limited"
  | "timeout"
  | "network"
  | "http"
  | "protocol"
  | "invalid_response"
  | "tool_error"
  | "not_implemented";

/** Shape of every error thrown by core. message and hint are fixed Tote text. */
export interface UcpErrorShape {
  readonly name: "UcpError";
  readonly code: UcpErrorCode;
  readonly message: string;
  /** What the caller or the user can do about it. */
  readonly hint: string;
  readonly retryable: boolean;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;
  readonly endpoint?: UcpEndpoint;
  readonly tool?: UcpToolName;
  /** Merchant or Shopify wording, if any. Untrusted, never logged. */
  readonly merchantMessages?: readonly MerchantMessage[];
}

/*
 * Runtime surface (ADR-001 decision 2, T-02b). These are the only ways code outside core
 * obtains core-minted values. Bodies live in core's internal modules (T-03).
 */

/** Outcome of an operation that fails as data instead of throwing. */
export type Result<T, E> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

/** The core-minted types that have a public parser. */
export type ParseTarget =
  | "ShopDomain"
  | "ProductId"
  | "VariantId"
  | "CartId"
  | "CountryCode"
  | "BuyerIp"
  | "Secret"
  | "Money";

/**
 * Why a parser refused its input. message and hint are fixed Tote text chosen by target;
 * they never echo the input, which may be untrusted text or a secret.
 */
export interface ParseError {
  readonly code: "invalid_input";
  readonly target: ParseTarget;
  readonly message: string;
  readonly hint: string;
}

/**
 * Parses a store hostname, for example "example.myshopify.com". Accepts only a bare
 * lowercase hostname: no scheme, port, path, query, userinfo, trailing dot or IP literal
 * (ADR-001 decision 9). Never throws; anything that is not such a string is an error.
 */
export function parseShopDomain(input: unknown): Result<ShopDomain, ParseError> {
  return parseWith("ShopDomain", internal.parseShopDomain, input);
}

/**
 * Parses a product GID in either form ProductId documents: "gid://shopify/p/{upid}"
 * (Global Catalog) or "gid://shopify/Product/<digits>" (store). The upid must be
 * non-empty with no whitespace, "/", "?" or "#"; its exact charset is fixed by T-03 from
 * documented or recorded fixtures. Never throws.
 */
export function parseProductId(input: unknown): Result<ProductId, ParseError> {
  return parseWith("ProductId", internal.parseProductId, input);
}

/**
 * Parses a variant GID of the form "gid://shopify/ProductVariant/<digits>". Never throws.
 */
export function parseVariantId(input: unknown): Result<VariantId, ParseError> {
  return parseWith("VariantId", internal.parseVariantId, input);
}

/**
 * Parses a cart GID such as "gid://shopify/Cart/cart_abc123" (Cart MCP example): the prefix
 * "gid://shopify/Cart/", a token of 1 to 256 letters, digits, "_" or "-", and an optional
 * "?key=" token of the same charset. Returns a redacted CartId registered with the log
 * scrubber. Never throws.
 */
export function parseCartId(input: unknown): Result<CartId, ParseError> {
  return parseWith("CartId", internal.parseCartId, input);
}

/** Parses an ISO 3166-1 alpha-2 country code in upper case, for example "PL". Never throws. */
export function parseCountryCode(input: unknown): Result<CountryCode, ParseError> {
  return parseWith("CountryCode", internal.parseCountryCode, input);
}

/**
 * Parses the buyer's public IPv4 or IPv6 address (TOTE_BUYER_IP, --buyer-ip). Refuses
 * loopback, private, link-local and unspecified addresses, IPv4-mapped IPv6 forms
 * included (ADR-001 decision 3). Never throws.
 */
export function parseBuyerIp(input: unknown): Result<BuyerIp, ParseError> {
  return parseWith("BuyerIp", internal.parseBuyerIp, input);
}

/**
 * Builds Money from a major-unit decimal string, for price filters and budgets from
 * config or tool input, for example { amount: "200.00", currency: "USD" }. Rules follow
 * ADR-001 decision 6: currency must be an upper-case ISO 4217 code in core's exponent
 * table; amount must be a non-negative decimal ("200", "200.5", "200.00") with no sign,
 * exponent, grouping or whitespace, and with at most as many fraction digits as the
 * currency's exponent (no rounding: "1.005" USD and "1.5" JPY are errors). minorUnits must
 * be a safe integer. The result's amount is the normalized display string ("200.50" USD,
 * "1500" JPY). Never throws.
 */
export function parseMoney(input: {
  readonly amount: string;
  readonly currency: unknown;
}): Result<Money, ParseError> {
  return parseWith("Money", internal.parseMoneyInput, input);
}

/**
 * Wraps a credential read from the environment (client secret, signing key PEM) as a
 * Secret and registers it with core's log scrubber. Refuses anything but a non-empty
 * string. Never throws.
 */
export function parseSecret(input: unknown): Result<Secret, ParseError> {
  return parseWith("Secret", internal.parseSecret, input);
}

/**
 * The only reader of UntrustedText. Returns the sanitized text. Called only by the agent's
 * untrusted-envelope serializer and by surfaces rendering product data to the human
 * (ADR-001 decision 8).
 */
export function readUntrustedText(text: UntrustedText): string {
  return readText(text);
}

/**
 * Opaque reference to a checkout handoff. The model only ever sees this. Minted only by a
 * HandoffVault from createHandoffVault. It is random, unguessable and holds nothing of the
 * URL or the shop, so a reference the model invents resolves to nothing.
 */
export type HandoffRef = Brand<string, "HandoffRef">;

/**
 * Opaque reference to a cart, handed to the model instead of the CartId (lead decision on
 * the T-04 blocker, ADR-001 decision 7). Random, unguessable, holds nothing of the cart id
 * or the shop. Only a CartRefRegistry mints it, and only the registry that minted it
 * resolves it. Not redacted: it is safe to show to the model.
 */
export type CartRef = Brand<string, "CartRef">;

/**
 * Maps CartRef values to the redacted CartId and its shop for the length of a session.
 * build_cart puts the cart here and gives the model only the CartRef; start_checkout
 * resolves it. In-memory only, never persisted. toJSON and util.inspect give a placeholder.
 */
export interface CartRefRegistry {
  /**
   * Returns the ref for this cart, minting one on first use. The same cart id and shop give
   * the same ref; the same cart id with another shop fails with invalid_input.
   */
  put(cartId: CartId, shop: ShopDomain): CartRef;
  /** The cart behind a ref from this registry, or undefined for any other value. */
  resolve(ref: CartRef): { readonly cartId: CartId; readonly shop: ShopDomain } | undefined;
}

/**
 * Holds continue_url values for the length of a session. start_checkout puts the URL here
 * and gives the model only the HandoffRef. The surface calls resolve() to show the URL to
 * the buyer. In-memory only, never persisted.
 */
export interface HandoffVault {
  put(url: ContinueUrl, shop: ShopDomain, source: "cart" | "checkout"): HandoffRef;
  resolve(ref: HandoffRef): ContinueUrl | undefined;
}

/**
 * Builds a UcpClient. Throws a "config" UcpError on an illegal config, checking at runtime
 * the same rules the UcpClientConfig union checks at compile time (ADR-001 decision 9).
 */
export function createUcpClient(config: UcpClientConfig, deps: ClientDependencies = {}): UcpClient {
  // Forward only the public seams, so an untyped caller cannot reach core's internal ones.
  const seams: { clock?: Clock; random?: () => number } = {};
  if (deps.clock !== undefined) seams.clock = deps.clock;
  if (deps.random !== undefined) seams.random = deps.random;
  return buildClient(config, seams);
}

/** Creates an empty in-memory CartRefRegistry. One per session. */
export function createCartRefRegistry(): CartRefRegistry {
  return new MemoryCartRefRegistry();
}

/** Creates an empty in-memory HandoffVault. One per session. */
export function createHandoffVault(): HandoffVault {
  return new MemoryHandoffVault();
}

// Further runtime exports (T-03). createFixtureTransport is the only way to build the
// FixtureTransport an OfflineClientConfig needs; UcpError lets callers check error codes.
export { systemClock } from "./clock.js";
export { UcpError, type UcpErrorOptions } from "./errors.js";
export { DEFAULT_RETRY_POLICY, DEFAULT_TIMEOUT_POLICY } from "./retry.js";
export {
  createFixtureTransport,
  createHttpTransport,
  type FixtureHandler,
  type HttpTransportOptions,
} from "./transport.js";
