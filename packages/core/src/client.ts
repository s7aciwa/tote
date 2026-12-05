import {
  createAuthProvider,
  createTokenFetcher,
  type AuthProvider,
  type TokenFetcher,
} from "./auth.js";
import {
  buildGetProductCatalog,
  buildSearchCatalog,
  clampPageLimit,
  LOOKUP_BATCH_SIZE,
  LOOKUP_MAX_IDS,
  mergeProducts,
  parsePagination,
  parseProduct,
  parseProducts,
  requireProducts,
  type CatalogSource,
} from "./catalog.js";
import { systemClock, type Clock } from "./clock.js";
import {
  buildCartObject,
  buildCheckoutObject,
  checkLines,
  cartIdOfResult,
  checkoutIdOfResult,
  parseCartResult,
  parseCheckoutResult,
  wireCartContext,
  wireCheckoutContext,
  type CartState,
  type MutableState,
  type WireContext,
} from "./commerce.js";
import { serverCodeOf, UcpError } from "./errors.js";
import type {
  AuthTier,
  CallOptions,
  Cart,
  CartId,
  CartInput,
  Checkout,
  CheckoutId,
  CheckoutInput,
  ClientDependencies,
  CatalogPage,
  CatalogSearchQuery,
  GetProductRequest,
  Logger,
  Product,
  ProductId,
  ShopDomain,
  Transport,
  UcpClient,
  UcpClientConfig,
  UcpEndpoint,
  UcpResponse,
  UcpToolName,
  VariantId,
} from "./index.js";
import { getRecord, isRecord, type JsonRecord } from "./json.js";
import {
  ANONYMOUS_CATALOG_RATE,
  AUTHENTICATED_CATALOG_RATE,
  LimiterRegistry,
  processLimiters,
  ShopGate,
  type TokenBucket,
} from "./limiter.js";
import {
  parseBuyerIp,
  parseProductId,
  parseShopDomain,
  parseVariantId,
  revealCartId,
  revealCheckoutId,
  tryParse,
} from "./parsers.js";
import { checkClientConfig, checkEndpointAllowed, type CheckedConfig } from "./policy.js";
import { createScrubbingLogger, registerSecretValue } from "./redacted.js";
import { randomUUID } from "node:crypto";
import { backoffDelayMs, isRetryable, parseRetryAfterMs, toolGroup } from "./retry.js";
import { assertToolAllowed, createHttpTransport } from "./transport.js";

/**
 * The public test seams plus two that stay inside core, because their types are core
 * internals. Core's own tests pass them; createUcpClient in index.ts passes only the
 * public ClientDependencies.
 */
export interface InternalDependencies extends ClientDependencies {
  /** Token endpoint client. Default: HTTPS POST to api.shopify.com. */
  readonly tokenFetcher?: TokenFetcher;
  /**
   * Rate-limit buckets. Default: the process-wide registry for network clients, and a
   * fresh registry per offline client, since fixture traffic never reaches Shopify.
   */
  readonly limiters?: LimiterRegistry;
}

const ANONYMOUS_WARNING =
  "Anonymous Global Catalog access shares one pool with all unauthenticated traffic and is not for production. Set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET.";

function abortedByCaller(): UcpError {
  return new UcpError("timeout", {
    message: "The call was aborted by the caller.",
    hint: "No action needed if the abort was intended.",
  });
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function toUcpError(error: unknown, attemptSignal: AbortSignal): UcpError {
  if (error instanceof UcpError) return error;
  if (attemptSignal.aborted) return new UcpError("timeout", { retryable: true });
  return new UcpError("network", { retryable: true });
}

/** Maps a non-200 HTTP status to the error of the retry table. */
function statusError(
  response: UcpResponse,
  endpoint: UcpEndpoint,
  tier: AuthTier,
  nowMs: number,
): UcpError {
  const status = response.status;
  // A non-200 may carry a JSON-RPC body; only its error.data.code token is kept (T-07b).
  const code = serverCodeOf(response.body);
  const server = code !== undefined ? { serverCode: code } : {};
  if (status === 401) return new UcpError("auth_failed", { httpStatus: status, ...server });
  if (status === 403) {
    return new UcpError("auth_failed", {
      message: "Shopify refused this call for the client's auth tier.",
      hint: "Checkout needs the Token or Signed tier. Check the agent profile capabilities.",
      httpStatus: status,
      ...server,
    });
  }
  if (status === 422) {
    const shopToken = tier === "token" && endpoint.kind === "shop";
    return new UcpError("auth_failed", {
      message: "Shopify rejected the request with HTTP 422.",
      hint: shopToken
        ? "Shop calls at the Token tier need a valid buyer IP. Set TOTE_BUYER_IP to your own public IP address."
        : "Check the request and the auth tier.",
      httpStatus: status,
      ...server,
    });
  }
  if (status === 429) {
    const retryAfterMs = parseRetryAfterMs(response.headers["retry-after"], nowMs);
    return new UcpError("rate_limited", {
      httpStatus: status,
      retryable: true,
      ...server,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    });
  }
  return new UcpError("http", {
    httpStatus: status,
    retryable: status === 408 || status >= 500,
    ...server,
  });
}

/** Reads result.structuredContent of a JSON-RPC 2.0 response. Never reads result.content. */
function structuredContent(body: unknown): JsonRecord {
  if (!isRecord(body) || body["jsonrpc"] !== "2.0") {
    throw new UcpError("protocol");
  }
  if (body["error"] !== undefined) {
    const code = serverCodeOf(body);
    throw new UcpError("tool_error", code !== undefined ? { serverCode: code } : {});
  }
  const result = getRecord(body, "result");
  if (result === undefined) throw new UcpError("protocol");
  if (result["isError"] === true) throw new UcpError("tool_error");
  const content = getRecord(result, "structuredContent");
  if (content === undefined) {
    throw new UcpError("invalid_response", { message: "The result has no structuredContent." });
  }
  return content;
}

/** One tools/call: the tool fields go next to meta in arguments. */
interface UcpCall {
  readonly endpoint: UcpEndpoint;
  readonly tool: UcpToolName;
  readonly fields: JsonRecord;
  readonly options: CallOptions | undefined;
  /** Sent as meta["idempotency-key"] on every attempt of this logical call. */
  readonly idempotencyKey?: string;
}

/** Most cart and checkout states one client keeps for PUT updates. Tote's own bound. */
const MAX_KEPT_STATES = 1000;

/** Keeps at most MAX_KEPT_STATES entries, dropping the oldest. */
function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  if (map.size >= MAX_KEPT_STATES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

class Client implements UcpClient {
  readonly tier: AuthTier;
  readonly #config: CheckedConfig;
  readonly #transport: Transport;
  readonly #auth: AuthProvider;
  readonly #clock: Clock;
  readonly #random: () => number;
  readonly #catalogBucket: TokenBucket;
  readonly #shopGate: ShopGate;
  readonly #logger: Logger;
  readonly #discoveredShops = new Set<string>();
  /** Results already served per cursor, to stop at the 1,000-result depth. */
  readonly #cursorDepth = new Map<string, number>();
  #warnedAnonymous = false;
  /** Request-side cart state per cart id, for full-state PUT updates. */
  readonly #carts = new Map<string, CartState>();
  /** Request-side checkout state per checkout id, for full replacement updates. */
  readonly #checkouts = new Map<string, MutableState>();
  /** Tail of the mutation queue per cart or checkout id. */
  readonly #mutations = new Map<string, Promise<void>>();

  constructor(config: UcpClientConfig, deps: InternalDependencies) {
    this.#config = checkClientConfig(config);
    this.#clock = deps.clock ?? systemClock;
    this.#random = deps.random ?? Math.random;
    this.#auth = createAuthProvider(
      config.auth,
      this.#clock,
      deps.tokenFetcher ?? createTokenFetcher(),
    );
    this.tier = config.auth.tier;
    this.#transport = this.#config.transport ?? createHttpTransport();
    this.#logger = createScrubbingLogger(config.logger);
    const limiters =
      deps.limiters ??
      (config.endpointPolicy.mode === "offline" ? new LimiterRegistry() : processLimiters);
    const auth = config.auth;
    this.#catalogBucket =
      auth.tier === "anonymous"
        ? limiters.bucket("anonymous", ANONYMOUS_CATALOG_RATE, this.#clock)
        : limiters.bucket(
            auth.tier === "token" ? `token:${auth.clientId}` : `signed:${auth.keyId}`,
            AUTHENTICATED_CATALOG_RATE,
            this.#clock,
          );
    this.#shopGate = new ShopGate(this.#clock);
  }

  async searchCatalog(query: CatalogSearchQuery, options?: CallOptions): Promise<CatalogPage> {
    if (!isRecord(query))
      throw new UcpError("invalid_input", { message: "The search query is missing." });
    const source = this.#source(query.target);
    const depth = query.cursor === undefined ? 0 : (this.#cursorDepth.get(query.cursor) ?? 0);
    if (depth >= 1000) return { products: [] };
    const catalog = buildSearchCatalog(
      query,
      source.kind === "global",
      clampPageLimit(query.limit, depth),
    );
    const { products, shops, pagination } = await this.#call(
      { endpoint: this.#endpoint(source), tool: "search_catalog", fields: { catalog }, options },
      (content) => ({
        ...parseProducts(requireProducts(content), source),
        pagination: parsePagination(content),
      }),
    );
    this.#discover(shops);
    const served = depth + products.length;
    if (pagination.nextCursor === undefined || served >= 1000) {
      return {
        products,
        ...(pagination.totalCountEstimate !== undefined
          ? { totalCountEstimate: pagination.totalCountEstimate }
          : {}),
      };
    }
    this.#rememberCursor(pagination.nextCursor, served);
    return { products, ...pagination };
  }

  async lookupCatalog(
    ids: readonly (ProductId | VariantId)[],
    options?: CallOptions,
  ): Promise<readonly Product[]> {
    const list: unknown = ids;
    if (!Array.isArray(list) || list.length === 0) {
      throw new UcpError("invalid_input", {
        message: "lookupCatalog needs at least one id.",
        hint: "Pass product or variant ids from earlier catalog results.",
      });
    }
    if (list.length > LOOKUP_MAX_IDS) {
      throw new UcpError("invalid_input", {
        message: "lookupCatalog takes at most 1000 ids per call.",
        hint: "Split the ids into several calls, or narrow the list first.",
      });
    }
    const entries: unknown[] = list;
    const checked = entries.map((id) => {
      const parsed = tryParse(parseProductId, id) ?? tryParse(parseVariantId, id);
      if (parsed === undefined) {
        throw new UcpError("invalid_input", {
          message: "An id is not a Shopify product or variant GID.",
          hint: "Pass product or variant ids from earlier catalog results.",
        });
      }
      return parsed;
    });
    const unique = [...new Set<string>(checked)];
    const source: CatalogSource = { kind: "global" };
    const products: Product[] = [];
    for (let start = 0; start < unique.length; start += LOOKUP_BATCH_SIZE) {
      const batch = unique.slice(start, start + LOOKUP_BATCH_SIZE);
      const parsed = await this.#call(
        {
          endpoint: { kind: "global-catalog" },
          tool: "lookup_catalog",
          fields: { catalog: { ids: batch } },
          options,
        },
        (content) => parseProducts(requireProducts(content), source),
      );
      this.#discover(parsed.shops);
      products.push(...parsed.products);
    }
    return mergeProducts(products);
  }

  async getProduct(request: GetProductRequest, options?: CallOptions): Promise<Product> {
    if (!isRecord(request))
      throw new UcpError("invalid_input", { message: "The product request is missing." });
    const source = this.#source(request.target);
    const catalog = buildGetProductCatalog(request);
    const { product, shops } = await this.#call(
      { endpoint: this.#endpoint(source), tool: "get_product", fields: { catalog }, options },
      (content) => {
        const parsed = parseProduct(content["product"], source);
        if (parsed.product === undefined) {
          throw new UcpError("invalid_response", {
            message: "The response has no product sold by a Shopify merchant.",
            hint: "The product may be missing, malformed, or offered only by external merchants.",
          });
        }
        return { product: parsed.product, shops: parsed.shops };
      },
    );
    this.#discover(shops);
    return product;
  }

  async createCart(shop: ShopDomain, input: CartInput, options?: CallOptions): Promise<Cart> {
    const target = parseShopDomain(shop);
    const { lines, context } = this.#cartInput(input, false);
    let orphan: CartId | undefined;
    try {
      const { cart, state } = await this.#call(
        {
          endpoint: { kind: "shop", shop: target },
          tool: "create_cart",
          fields: { cart: buildCartObject(lines, context, undefined) },
          options,
        },
        (content) => {
          try {
            return parseCartResult(content, target, undefined, undefined, context);
          } catch (error) {
            if (error instanceof UcpError && error.code === "invalid_response") {
              orphan = cartIdOfResult(content);
            }
            throw error;
          }
        },
      );
      remember(this.#carts, cart.id.reveal(), state);
      return cart;
    } catch (error) {
      if (orphan !== undefined) await this.#cancelOrphanCart(target, orphan, options);
      throw error;
    }
  }

  /**
   * Cancels a cart that Shopify created but whose create_cart result Tote rejected with
   * invalid_response, so the cart does not stay open on the merchant side (T-06 critic
   * re-check 2, item 3). A failed cancel is logged without the id and does not replace the
   * original error.
   */
  async #cancelOrphanCart(shop: ShopDomain, id: CartId, options?: CallOptions): Promise<void> {
    try {
      await this.cancelCart(shop, id, options);
    } catch (error) {
      this.#logger.warn("Could not cancel a cart whose create_cart result did not parse.", {
        tool: "cancel_cart",
        code: error instanceof UcpError ? error.code : "unknown",
      });
    }
  }

  async getCart(shop: ShopDomain, id: CartId, options?: CallOptions): Promise<Cart> {
    const target = parseShopDomain(shop);
    const wireId = revealCartId(id);
    this.#checkShop(this.#carts.get(wireId), target);
    return this.#readCart(target, id, wireId, options);
  }

  async updateCart(
    shop: ShopDomain,
    id: CartId,
    input: CartInput,
    options?: CallOptions,
  ): Promise<Cart> {
    const target = parseShopDomain(shop);
    const wireId = revealCartId(id);
    const { lines, context } = this.#cartInput(input, true);
    return this.#exclusive(`cart:${wireId}`, async () => {
      const known = this.#carts.get(wireId);
      this.#checkShop(known, target);
      if (known === undefined) await this.#readCart(target, id, wireId, options);
      const previous = this.#carts.get(wireId);
      const keptContext = context ?? previous?.context;
      const { cart, state } = await this.#call(
        {
          endpoint: { kind: "shop", shop: target },
          tool: "update_cart",
          fields: {
            id: wireId,
            cart: buildCartObject(lines, keptContext, previous?.attribution),
          },
          options,
        },
        (content) => parseCartResult(content, target, id, previous, keptContext),
      );
      remember(this.#carts, wireId, state);
      return cart;
    });
  }

  async cancelCart(shop: ShopDomain, id: CartId, options?: CallOptions): Promise<void> {
    const target = parseShopDomain(shop);
    const wireId = revealCartId(id);
    this.#checkShop(this.#carts.get(wireId), target);
    await this.#exclusive(`cart:${wireId}`, async () => {
      await this.#call(
        {
          endpoint: { kind: "shop", shop: target },
          tool: "cancel_cart",
          fields: { id: wireId },
          options,
          idempotencyKey: randomUUID(),
        },
        (content) => parseCartResult(content, target, id, undefined, undefined),
      );
      this.#carts.delete(wireId);
    });
  }

  async createCheckout(
    shop: ShopDomain,
    from: { readonly cartId: CartId },
    options?: CallOptions,
  ): Promise<Checkout> {
    this.#requireCheckoutTier();
    const target = parseShopDomain(shop);
    if (!isRecord(from)) {
      throw new UcpError("invalid_input", {
        message: "createCheckout needs { cartId }.",
        hint: "Pass the id of a cart created on the same shop.",
      });
    }
    const cartId = revealCartId(from.cartId);
    this.#checkShop(this.#carts.get(cartId), target);
    let orphan: CheckoutId | undefined;
    try {
      // Same queue as updateCart and cancelCart on this cart, so the checkout converts the
      // cart contents of the last finished mutation, never a half-applied one.
      return await this.#exclusive(`cart:${cartId}`, async () => {
        const { checkout, state } = await this.#call(
          {
            endpoint: { kind: "shop", shop: target },
            tool: "create_checkout",
            fields: { checkout: { cart_id: cartId, line_items: [] } },
            options,
          },
          (content) => {
            try {
              return parseCheckoutResult(content, target, undefined, undefined, undefined);
            } catch (error) {
              if (error instanceof UcpError && error.code === "invalid_response") {
                orphan = checkoutIdOfResult(content);
              }
              throw error;
            }
          },
        );
        remember(this.#checkouts, checkout.id.reveal(), state);
        return checkout;
      });
    } catch (error) {
      if (orphan !== undefined) await this.#cancelOrphanCheckout(target, orphan, options);
      throw error;
    }
  }

  /**
   * Cancels a checkout that Shopify created but whose create_checkout result Tote rejected
   * with invalid_response (nested line_items, a line without a variant id), so the checkout
   * does not stay open on the merchant side (T-06 critic re-check 3, LOW 2). A failed cancel
   * is logged without the id and does not replace the original error.
   */
  async #cancelOrphanCheckout(
    shop: ShopDomain,
    id: CheckoutId,
    options?: CallOptions,
  ): Promise<void> {
    try {
      await this.cancelCheckout(shop, id, options);
    } catch (error) {
      this.#logger.warn("Could not cancel a checkout whose create_checkout result did not parse.", {
        tool: "cancel_checkout",
        code: error instanceof UcpError ? error.code : "unknown",
      });
    }
  }

  async getCheckout(shop: ShopDomain, id: CheckoutId, options?: CallOptions): Promise<Checkout> {
    this.#requireCheckoutTier();
    const target = parseShopDomain(shop);
    const wireId = revealCheckoutId(id);
    this.#checkShop(this.#checkouts.get(wireId), target);
    return this.#readCheckout(target, id, wireId, options);
  }

  async updateCheckout(
    shop: ShopDomain,
    id: CheckoutId,
    input: CheckoutInput,
    options?: CallOptions,
  ): Promise<Checkout> {
    this.#requireCheckoutTier();
    const target = parseShopDomain(shop);
    const wireId = revealCheckoutId(id);
    if (!isRecord(input)) {
      throw new UcpError("invalid_input", {
        message: "The checkout input is missing.",
        hint: "Pass { lines, shipToCountry }.",
      });
    }
    const lines = checkLines(input.lines, false);
    const context = wireCheckoutContext(input.shipToCountry);
    return this.#exclusive(`checkout:${wireId}`, async () => {
      const known = this.#checkouts.get(wireId);
      this.#checkShop(known, target);
      if (known === undefined) await this.#readCheckout(target, id, wireId, options);
      const previous = this.#checkouts.get(wireId);
      const keptContext = context ?? previous?.context;
      const { checkout, state } = await this.#call(
        {
          endpoint: { kind: "shop", shop: target },
          tool: "update_checkout",
          fields: {
            id: wireId,
            checkout: buildCheckoutObject(lines, keptContext, previous?.attribution),
          },
          options,
        },
        (content) => parseCheckoutResult(content, target, id, previous, keptContext),
      );
      remember(this.#checkouts, wireId, state);
      return checkout;
    });
  }

  async cancelCheckout(shop: ShopDomain, id: CheckoutId, options?: CallOptions): Promise<void> {
    this.#requireCheckoutTier();
    const target = parseShopDomain(shop);
    const wireId = revealCheckoutId(id);
    this.#checkShop(this.#checkouts.get(wireId), target);
    await this.#exclusive(`checkout:${wireId}`, async () => {
      await this.#call(
        {
          endpoint: { kind: "shop", shop: target },
          tool: "cancel_checkout",
          fields: { id: wireId },
          options,
          idempotencyKey: randomUUID(),
        },
        (content) => parseCheckoutResult(content, target, id, undefined, undefined),
      );
      this.#checkouts.delete(wireId);
    });
  }

  #cartInput(
    input: CartInput,
    allowEmpty: boolean,
  ): { lines: ReturnType<typeof checkLines>; context: WireContext | undefined } {
    if (!isRecord(input)) {
      throw new UcpError("invalid_input", {
        message: "The cart input is missing.",
        hint: "Pass { lines, context }.",
      });
    }
    return { lines: checkLines(input.lines, allowEmpty), context: wireCartContext(input.context) };
  }

  async #readCart(
    shop: ShopDomain,
    id: CartId,
    wireId: string,
    options: CallOptions | undefined,
  ): Promise<Cart> {
    const previous = this.#carts.get(wireId);
    const { cart, state } = await this.#call(
      { endpoint: { kind: "shop", shop }, tool: "get_cart", fields: { id: wireId }, options },
      (content) => parseCartResult(content, shop, id, previous, previous?.context),
    );
    remember(this.#carts, wireId, state);
    return cart;
  }

  async #readCheckout(
    shop: ShopDomain,
    id: CheckoutId,
    wireId: string,
    options: CallOptions | undefined,
  ): Promise<Checkout> {
    const previous = this.#checkouts.get(wireId);
    const { checkout, state } = await this.#call(
      { endpoint: { kind: "shop", shop }, tool: "get_checkout", fields: { id: wireId }, options },
      (content) => parseCheckoutResult(content, shop, id, previous, previous?.context),
    );
    remember(this.#checkouts, wireId, state);
    return checkout;
  }

  /**
   * Checkout needs the Token or Signed tier (ADR-001 decision 3). An Anonymous client fails
   * before any I/O with a hint to add credentials.
   */
  #requireCheckoutTier(): void {
    if (this.tier === "anonymous") {
      throw new UcpError("config", {
        message: "Checkout is not available at the Anonymous tier.",
        hint: "Set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET in .env to use the Token tier.",
      });
    }
  }

  /** Refuses a known cart or checkout id used with another shop. */
  #checkShop(state: { readonly shop: ShopDomain } | undefined, shop: ShopDomain): void {
    if (state !== undefined && state.shop !== shop) {
      throw new UcpError("invalid_input", {
        message: "The id belongs to a different shop.",
        hint: "Use the shop the cart or checkout was created on.",
      });
    }
  }

  /**
   * Runs one mutation at a time per key (cart or checkout id), in call order, so two
   * full-state updates never race (ADR-001 decision 4).
   */
  async #exclusive<T>(key: string, run: () => Promise<T>): Promise<T> {
    const before = this.#mutations.get(key) ?? Promise.resolve();
    let done = (): void => undefined;
    const mine = new Promise<void>((resolve) => {
      done = resolve;
    });
    const tail = before.then(() => mine);
    this.#mutations.set(key, tail);
    try {
      await before;
      return await run();
    } finally {
      done();
      if (this.#mutations.get(key) === tail) this.#mutations.delete(key);
    }
  }

  #source(target: CatalogSearchQuery["target"]): CatalogSource {
    if (target === undefined) return { kind: "global" };
    if (!isRecord(target))
      throw new UcpError("invalid_input", { message: "The catalog target is invalid." });
    if (target.kind === "global") return { kind: "global" };
    if (target.kind === "shop") return { kind: "shop", shop: parseShopDomain(target.shop) };
    throw new UcpError("invalid_input", {
      message: "The catalog target kind is not global or shop.",
    });
  }

  #endpoint(source: CatalogSource): UcpEndpoint {
    return source.kind === "global"
      ? { kind: "global-catalog" }
      : { kind: "shop", shop: source.shop };
  }

  #discover(shops: readonly ShopDomain[]): void {
    for (const shop of shops) this.#discoveredShops.add(shop);
  }

  #rememberCursor(cursor: string, depth: number): void {
    if (this.#cursorDepth.size >= 1000) {
      const oldest = this.#cursorDepth.keys().next().value;
      if (oldest !== undefined) this.#cursorDepth.delete(oldest);
    }
    this.#cursorDepth.set(cursor, depth);
  }

  /**
   * Checks, then sends one tools/call with limits, retries and timeouts, and parses the
   * structuredContent. Errors carry the endpoint and tool.
   */
  async #call<T>(call: UcpCall, parse: (content: JsonRecord) => T): Promise<T> {
    try {
      return parse(await this.#callUnchecked(call));
    } catch (error) {
      if (error instanceof UcpError) throw error.withContext(call.endpoint, call.tool);
      throw error;
    }
  }

  async #callUnchecked({
    endpoint,
    tool,
    fields,
    options,
    idempotencyKey,
  }: UcpCall): Promise<JsonRecord> {
    assertToolAllowed(tool);
    const profile = this.#config.agentProfileUrl;
    if (profile === undefined) throw new UcpError("agent_profile_required");
    checkEndpointAllowed(this.#config.policy, endpoint, this.#discoveredShops);
    const buyerHeaders: Record<string, string> = {};
    if (this.tier === "token" && endpoint.kind === "shop") {
      const buyer: unknown = options?.buyer;
      if (!isRecord(buyer)) throw new UcpError("buyer_ip_required");
      const ip = parseBuyerIp(buyer["ip"]);
      registerSecretValue(ip);
      buyerHeaders["shopify-buyer-ip"] = ip;
    }
    const meta = {
      "ucp-agent": { profile },
      ...(idempotencyKey !== undefined ? { "idempotency-key": idempotencyKey } : {}),
    };
    const args = { meta, ...fields };
    const { retry, timeouts } = this.#config;
    const callerSignal = options?.signal;
    const deadline = this.#clock.now() + timeouts.totalMs;
    const group = toolGroup(tool);
    let attempt = 0;
    let refreshed = false;
    for (;;) {
      if (isAborted(callerSignal)) throw abortedByCaller();
      const remaining = deadline - this.#clock.now();
      if (remaining <= 0)
        throw new UcpError("timeout", { message: "The call ran out of its total time budget." });
      const attemptSignal = AbortSignal.any([
        AbortSignal.timeout(Math.min(timeouts.attemptMs, remaining)),
        ...(callerSignal !== undefined ? [callerSignal] : []),
      ]);
      let error: UcpError;
      let rejectedToken = false;
      let release = (): void => undefined;
      try {
        release = await this.#enter(endpoint, group, attemptSignal);
        const authHeaders = await this.#auth.headers(attemptSignal);
        const response = await this.#transport.send(
          { endpoint, tool, arguments: args, headers: { ...authHeaders, ...buyerHeaders } },
          attemptSignal,
        );
        if (response.status === 200) return structuredContent(response.body);
        rejectedToken = response.status === 401;
        error = statusError(response, endpoint, this.tier, this.#clock.now());
      } catch (caught) {
        if (isAborted(callerSignal)) throw abortedByCaller();
        error = toUcpError(caught, attemptSignal);
        if (
          error.code === "protocol" ||
          error.code === "tool_error" ||
          error.code === "invalid_response"
        )
          throw error;
      } finally {
        release();
      }
      if (rejectedToken && this.#auth.canRefresh && !refreshed) {
        refreshed = true;
        this.#auth.invalidate();
        this.#logger.info("Token rejected, refreshing once.", { tool });
        continue;
      }
      if (
        error.code === "rate_limited" &&
        error.retryAfterMs !== undefined &&
        endpoint.kind === "shop"
      ) {
        this.#shopGate.block(endpoint.shop, this.#clock.now() + error.retryAfterMs);
      }
      if (!isRetryable(error, group) || attempt + 1 >= retry.maxAttempts) throw error;
      if (error.retryAfterMs !== undefined && error.retryAfterMs > retry.maxRetryAfterMs) {
        throw new UcpError("rate_limited", {
          message: "Shopify asked to wait longer than Tote waits within one call.",
          httpStatus: 429,
          retryAfterMs: error.retryAfterMs,
        });
      }
      const delay = Math.max(error.retryAfterMs ?? 0, backoffDelayMs(retry, attempt, this.#random));
      if (this.#clock.now() + delay >= deadline) throw error;
      this.#logger.warn("Retrying UCP call.", {
        tool,
        attempt: attempt + 1,
        code: error.code,
        delayMs: delay,
      });
      try {
        await this.#clock.sleep(delay, callerSignal);
      } catch {
        throw abortedByCaller();
      }
      attempt += 1;
    }
  }

  /** Waits for the endpoint's rate limit and returns the slot release. */
  async #enter(
    endpoint: UcpEndpoint,
    group: ReturnType<typeof toolGroup>,
    signal: AbortSignal,
  ): Promise<() => void> {
    if (endpoint.kind === "shop") {
      if (group === "read") return this.#shopGate.enterRead(endpoint.shop, signal);
      await this.#shopGate.waitForBlock(endpoint.shop, signal);
      return () => undefined;
    }
    if (this.tier === "anonymous" && !this.#warnedAnonymous) {
      this.#warnedAnonymous = true;
      this.#logger.warn(ANONYMOUS_WARNING);
    }
    await this.#catalogBucket.acquire(signal);
    return () => undefined;
  }
}

/**
 * Builds a UcpClient (ADR-001). Throws a "config" UcpError on an illegal config, checking
 * at runtime the same rules the UcpClientConfig union checks at compile time.
 */
export function createClient(config: UcpClientConfig, deps: InternalDependencies = {}): UcpClient {
  return new Client(config, deps);
}
