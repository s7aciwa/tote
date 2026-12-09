/**
 * The five Tote tools (ADR-001 decisions 6 and 8). Each validates its input, accepts only
 * ids and shops this session has seen in structured results or configuration, and returns
 * expected failures as ToolError data instead of throwing.
 */
import {
  parseCountryCode,
  parseProductId,
  parseShopDomain,
  parseVariantId,
  UcpError,
} from "@tote/core";
import type {
  CallOptions,
  CartId,
  CartLine,
  CartRef,
  CatalogTarget,
  ContinueUrl,
  CountryCode,
  HandoffRef,
  HandoffVault,
  MerchantMessage,
  Product,
  Variant,
  ShopDomain,
  UcpClient,
  VariantId,
} from "@tote/core";
import { checkConstraints } from "./constraints.js";
import { untrustedSame, untrustedSizeOption, untrustedSizeStatus } from "./untrusted.js";
import type { CheckFacts } from "./constraints.js";
import { toolError, toolErrorFromThrown } from "./errors.js";
import type {
  BuildCartInput,
  BuildCartOutput,
  CandidateView,
  CompareInput,
  CompareOutput,
  Constraint,
  ConstraintResult,
  OverridePolicy,
  Verdict,
  SearchInput,
  SearchOutput,
  SessionState,
  StartCheckoutInput,
  StartCheckoutOutput,
  ToolContext,
  ToolErrorCode,
  ToolResult,
  ToolsetDeps,
  ToteToolset,
} from "./index.js";
import { recordProducts, sessionInternals } from "./session.js";
import type { SessionInternals } from "./session.js";
import {
  INPUT_SCHEMAS,
  validateBuildCartInput,
  validateCompareInput,
  validateGetProductInput,
  validateSearchInput,
  validateStartCheckoutInput,
} from "./validate.js";

/**
 * Whether the cart the store returned holds exactly the requested (variantId, quantity)
 * lines, as a multiset (T-06 item 2). Core leaves a line without a variant id out of
 * Cart.lines, so such a line shows up here as a missing or short line: a mismatch.
 */
function sameLines(requested: readonly CartLine[], returned: readonly CartLine[]): boolean {
  if (requested.length !== returned.length) return false;
  const counts = new Map<string, number>();
  for (const line of requested) {
    const key = `${line.variantId}\u0000${String(line.quantity)}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const line of returned) {
    const key = `${line.variantId}\u0000${String(line.quantity)}`;
    const left = counts.get(key) ?? 0;
    if (left === 0) return false;
    counts.set(key, left - 1);
  }
  return true;
}

/**
 * Cancels a cart or checkout Tote refused, so the buyer is not left with a merchant cart
 * or checkout Tote never showed them. A failed cancel changes nothing for the buyer: Tote
 * holds no handoff for it, so it is not reported.
 */
async function cancelQuietly(cancel: () => Promise<void>): Promise<void> {
  try {
    await cancel();
  } catch {
    // See above: the refused cart or checkout is unreachable through Tote either way.
  }
}

/**
 * The key of the product a variant belongs to: its shop and product id, so the same id in two
 * shops is two products. Undefined for a variant Tote has not seen with a shop.
 */
function productKey(state: SessionInternals, id: VariantId): string | undefined {
  const product = state.variants.get(id)?.product.id;
  const shop = state.seenVariants.get(id);
  return product === undefined || shop === undefined ? undefined : `${shop} ${product}`;
}

/**
 * Whether these lines fit what the buyer asked for, counting every cart this session built
 * or is building (T-06 re-check item 5, T-05h, T-05i): at most SessionState.lines distinct
 * lines in all, no variant on a second line, and at most one variant of each product, so
 * neither an extra line, a split line, a second size of the same product nor a second
 * build_cart call can put more units or other items on handoffs than the buyer asked for.
 */
function linesFit(
  state: SessionInternals,
  context: ToolContext,
  lines: readonly CartLine[],
): boolean {
  if (lines.some((line) => state.cartedVariants.has(line.variantId))) return false;
  if (state.cartedVariants.size + lines.length > context.session.lines) return false;
  const products = new Set(state.cartedVariants.values());
  for (const line of lines) {
    const key = productKey(state, line.variantId);
    if (key === undefined || products.has(key)) return false;
    products.add(key);
  }
  return true;
}

/** Reserves the lines of a cart being built, with their products (see linesFit). */
function reserveLines(state: SessionInternals, lines: readonly CartLine[]): void {
  for (const line of lines) {
    state.cartedVariants.set(line.variantId, productKey(state, line.variantId) ?? "");
  }
}

/** Frees the lines of a cart Tote refused or withdrew, so another cart may use them. */
function releaseLines(state: SessionInternals, lines: readonly CartLine[]): void {
  for (const line of lines) state.cartedVariants.delete(line.variantId);
}

/**
 * The documented merchant message code for items that cannot be delivered. Shopify:
 * "`address_undeliverable`": "Shopify can't find a delivery option for the destination.",
 * action "Ask the buyer for a different address or remove items that can't ship."
 * (https://shopify.dev/docs/agents/carts-and-checkout/checkout-errors). UCP Standard
 * Errors: "Cannot deliver to the provided address"
 * (https://ucp.dev/2026-08-25/specification/shopping/checkout/). Both fetched 2026-11-20.
 * Only this structured code counts; merchant content text is never matched (T-05c).
 */
export const UNDELIVERABLE_CODE = "address_undeliverable";

/**
 * The merchant message code for a checkout that has no delivery address yet. Live runs of
 * 2026-11-20 (lead trace) return it with delivery_no_delivery_available on every checkout
 * created without an address, so neither code says the items cannot ship (T-09d A).
 */
export const ADDRESS_REQUIRED_CODE = "delivery_address_required";

/**
 * The merchant message code a store returns when it leaves an item out of a cart because it
 * is out of stock (live create_cart, lead trace 2026-11-20). Only this structured code
 * counts; merchant content is never matched (T-05f).
 */
export const OUT_OF_STOCK_CODE = "merchandise_out_of_stock";

/**
 * The requested variants the store left out of the cart, when that is the only difference:
 * every returned line is a requested line, unchanged. undefined when the cart differs in
 * any other way (another variant, another quantity, an extra line).
 */
function droppedVariants(
  requested: readonly CartLine[],
  returned: readonly CartLine[],
): VariantId[] | undefined {
  const left = [...requested];
  for (const line of returned) {
    const index = left.findIndex(
      (wanted) => wanted.variantId === line.variantId && wanted.quantity === line.quantity,
    );
    if (index === -1) return undefined;
    left.splice(index, 1);
  }
  return left.length > 0 ? left.map((line) => line.variantId) : undefined;
}

/** Offers a run may drop for shipping: the first one and at most 2 more (T-05c). */
export const MAX_UNDELIVERABLE_OFFERS = 3;

/** Whether a merchant message list carries the documented cannot-deliver code. */
function reportsUndeliverable(messages: readonly MerchantMessage[]): boolean {
  return messages.some((message) => message.code === UNDELIVERABLE_CODE);
}

/**
 * Records that the store cannot deliver these lines: marks their variants, counts the
 * offer, releases the cart's lines, forgets the cart and withdraws its handoff, so neither
 * the run result nor a surface presents it. The caller cancels the cart and checkout.
 */
function markUndeliverable(
  state: SessionInternals,
  context: ToolContext,
  lines: readonly CartLine[],
  cartRef: CartRef | undefined,
): void {
  for (const line of lines) state.undeliverable.add(line.variantId);
  // A stored compare result still says ship_to deferred; redo it so the run result shows
  // the store's answer: ship_to unmet, verdict violates (T-05g).
  for (const line of lines) redo(state, context, line.variantId);
  state.undeliverableOffers += 1;
  releaseLines(state, lines);
  if (cartRef === undefined) return;
  state.carts.delete(cartRef);
  const handoff = state.cartHandoffs.get(cartRef);
  state.cartHandoffs.delete(cartRef);
  if (handoff === undefined) return;
  const index = state.handoffs.indexOf(handoff);
  if (index >= 0) state.handoffs.splice(index, 1);
  state.emit({ type: "handoff_withdrawn", handoff, reason: "address_undeliverable" });
}

/** Default search page size. */
const DEFAULT_SEARCH_LIMIT = 10;

function fail<O>(code: ToolErrorCode): ToolResult<O> {
  return { ok: false, error: toolError(code) };
}

function failFromThrown<O>(thrown: unknown): ToolResult<O> {
  return { ok: false, error: toolErrorFromThrown(thrown) };
}

function callOptions(context: ToolContext): CallOptions {
  return context.buyer === undefined
    ? { signal: context.signal }
    : { signal: context.signal, buyer: context.buyer };
}

/**
 * The product as shown to the model, with its description and each variant's options
 * (T-05h). Untrusted fields keep their brand until serialization, which caps them.
 */
function candidateView(product: Product): CandidateView {
  return {
    productId: product.id,
    title: product.title,
    ...(product.description !== undefined ? { description: product.description } : {}),
    variants: product.variants.map((variant) => ({
      variantId: variant.id,
      ...(variant.shop !== undefined ? { shop: variant.shop } : {}),
      title: variant.title,
      price: variant.price,
      available: variant.available,
      options: variant.options,
    })),
  };
}

/** What the session knows about a variant beyond its catalog record. */
export function factsOf(state: SessionInternals, session: SessionState, id: VariantId): CheckFacts {
  const searchPrice = state.searchPrices.get(id);
  const productId = state.variants.get(id)?.product.id;
  const sizeOutcome = productId === undefined ? undefined : state.sizeOutcomes.get(productId);
  return {
    undeliverable: state.undeliverable.has(id),
    multiItem: session.lines > 1,
    ...(searchPrice !== undefined ? { searchPrice } : {}),
    ...(sizeOutcome !== undefined ? { sizeOutcome } : {}),
  };
}

/**
 * Checks the run's constraints against one seen variant with what the session knows about
 * it, and flags a variant the store reported out of stock (T-05f).
 */
function judge(
  state: SessionInternals,
  context: ToolContext,
  seen: { readonly product: Product; readonly variant: Variant },
  shop: ShopDomain,
  id: VariantId,
): ConstraintResult {
  const result = checkConstraints(
    context.session.constraints,
    seen.product,
    seen.variant,
    shop,
    factsOf(state, context.session, id),
  );
  return state.outOfStock.has(id) ? { ...result, outOfStock: true } : result;
}

/** A product view with every variant the store reported out of stock shown unavailable. */
function stockView(state: SessionInternals, view: CandidateView): CandidateView {
  if (!view.variants.some((variant) => state.outOfStock.has(variant.variantId))) return view;
  return {
    ...view,
    variants: view.variants.map((variant) =>
      state.outOfStock.has(variant.variantId) ? { ...variant, available: false } : variant,
    ),
  };
}

/** Recomputes a stored compare result for a variant from its current record and facts. */
function redo(state: SessionInternals, context: ToolContext, id: VariantId): void {
  const shop = state.seenVariants.get(id);
  const seen = state.variants.get(id);
  if (!state.results.has(id) || shop === undefined || seen === undefined) return;
  state.results.set(id, judge(state, context, seen, shop, id));
}

/** Whether a verdict lets build_cart proceed without an override. */
export function cartable(verdict: Verdict): boolean {
  return verdict === "satisfies" || verdict === "satisfies_pending_shipping";
}

/** The buyer's Size constraint, if there is one. */
function sizeConstraintOf(
  context: ToolContext,
): Extract<Constraint, { kind: "variant_option" }> | undefined {
  for (const constraint of context.session.constraints) {
    if (constraint.kind === "variant_option" && constraint.name.trim().toLowerCase() === "size") {
      return constraint;
    }
  }
  return undefined;
}

/** Whether a variant's own options carry the buyer's size (one listed size option, met). */
function variantHasSize(
  variant: Variant,
  size: Extract<Constraint, { kind: "variant_option" }>,
): boolean {
  const options = variant.options.filter(
    (option) => untrustedSizeOption(option.name) !== undefined,
  );
  const [option] = options;
  if (options.length !== 1 || option === undefined) return false;
  const nameSystem = untrustedSizeOption(option.name)?.system;
  return untrustedSizeStatus(option.value, size.value, size.system, nameSystem) === "met";
}

/**
 * The size follow-up (T-03d). When the buyer has a Size constraint and the product page
 * lists exactly one size option, the buyer's size is matched against its values with the
 * T-05c/T-09d rules. One matching value that is available leads to one more get_product
 * with selected = [that value, plus the selected values of the other options], and the
 * response's own variants are recorded. A matching value with available or exists false,
 * or values that are all another size, mark the product's size "unmet". Nothing happens
 * when the match is unclear (no value, several values, unknown values). At most one
 * follow-up per product per run. Returns the follow-up product, or undefined.
 */
async function sizeFollowUp(
  ucp: UcpClient,
  state: SessionInternals,
  context: ToolContext,
  product: Product,
  request: { readonly target: CatalogTarget; readonly shipToCountry?: CountryCode },
): Promise<Product | undefined> {
  const size = sizeConstraintOf(context);
  if (size === undefined || state.sizeFollowUps.has(product.id)) return undefined;
  const options = (product.options ?? []).filter(
    (option) => untrustedSizeOption(option.name) !== undefined,
  );
  const [option] = options;
  if (options.length !== 1 || option === undefined) return undefined;
  const nameSystem = untrustedSizeOption(option.name)?.system;
  const statuses = option.values.map((value) =>
    untrustedSizeStatus(value.label, size.value, size.system, nameSystem),
  );
  const matches = option.values.filter((_, index) => statuses[index] === "met");
  const [match] = matches;
  if (match === undefined) {
    if (statuses.length > 0 && statuses.every((status) => status === "unmet")) {
      state.sizeOutcomes.set(product.id, "absent");
    }
    return undefined;
  }
  if (matches.length !== 1) return undefined;
  if (match.available === false || match.exists === false) {
    state.sizeOutcomes.set(product.id, "unavailable");
    return undefined;
  }
  state.sizeFollowUps.add(product.id);
  const others = (product.selected ?? []).filter(
    (selected) =>
      untrustedSizeOption(selected.name) === undefined &&
      !untrustedSame(selected.name, option.name),
  );
  let followUp;
  try {
    followUp = await ucp.getProduct(
      {
        id: product.id,
        target: request.target,
        ...(request.shipToCountry !== undefined ? { shipToCountry: request.shipToCountry } : {}),
        selections: [{ name: option.name, label: match.label }, ...others],
      },
      callOptions(context),
    );
  } catch {
    // The first response stands; the follow-up is an improvement, not a requirement.
    return undefined;
  }
  // Only variants of this response that carry the buyer's size are kept for the cart.
  const sized = followUp.variants.filter((variant) => variantHasSize(variant, size));
  if (sized.length === 0) return undefined;
  const kept: Product = { ...followUp, variants: sized };
  recordProducts(state, [kept], request.target, "product_page");
  return kept;
}

/**
 * The search output for a product: variants with a product page record show that record,
 * so the model and surfaces see the price Tote judges (T-05d).
 */
function searchView(state: SessionInternals, product: Product): CandidateView {
  return stockView(
    state,
    candidateView({
      ...product,
      variants: product.variants.map((variant) =>
        state.productPage.has(variant.id)
          ? (state.variants.get(variant.id)?.variant ?? variant)
          : variant,
      ),
    }),
  );
}

/** The buyer's ship_to country, if a constraint names one. */
function shipToFromConstraints(context: ToolContext): CountryCode | undefined {
  for (const constraint of context.session.constraints) {
    if (constraint.kind === "ship_to") return constraint.country;
  }
  return undefined;
}

/**
 * Puts a continue_url into the vault and records the handoff: for redaction from model
 * text, for the run result and as a handoff event. The only place the agent reveals a
 * continue_url, and every cart or checkout handoff goes through it.
 */
function handOff(
  state: SessionInternals,
  vault: HandoffVault,
  url: ContinueUrl,
  shop: ShopDomain,
  source: "cart" | "checkout",
): HandoffRef {
  state.secrets.add(url.reveal());
  const handoff = vault.put(url, shop, source);
  state.handoffs.push(handoff);
  state.emit({ type: "handoff", handoff, shop });
  return handoff;
}

/** The CartRef this session issued that equals the model's string, or undefined. */
function issuedCartRef(state: SessionInternals, raw: string): CartRef | undefined {
  for (const ref of state.carts.keys()) {
    if (ref === raw) return ref;
  }
  return undefined;
}

/**
 * The override gate (ADR-001 decision 6). Returns undefined when the cart may be built,
 * or the error code to return.
 */
async function overrideGate(
  state: SessionInternals,
  gaps: readonly ConstraintResult[],
  accept: boolean,
  policy: OverridePolicy,
): Promise<ToolErrorCode | undefined> {
  if (gaps.length === 0) return undefined;
  if (!accept) return "constraint_gap";
  if (policy.mode === "deny") {
    for (const gap of gaps) {
      if (gap.variantId === undefined) continue;
      state.overrideAttempts += 1;
      state.emit({ type: "override_attempted", variantId: gap.variantId });
    }
    return "override_denied";
  }
  for (const gap of gaps) {
    if (gap.variantId === undefined) return "override_declined";
    // Only an explicit true from the human approves; a throw or any other value declines.
    const confirmed = await policy
      .confirm({ shop: gap.shop, variantId: gap.variantId, results: [gap] })
      .catch(() => false);
    if (confirmed !== true) return "override_declined";
  }
  for (const gap of gaps) {
    if (gap.variantId === undefined) continue;
    state.constraintOverrides += 1;
    state.emit({ type: "constraint_override", variantId: gap.variantId });
  }
  return undefined;
}

/**
 * Creates the merchant checkout for a cart and turns core's typed outcome into the tool
 * output. An escalation always becomes a handoff to the escalation's own continue_url.
 *
 * A checkout whose (variantId, quantity) lines differ from the cart's, as a multiset, or
 * that has no parsed lines, is cancelled and never handed off, whatever its outcome (T-06
 * critic re-check 2, item 1). The cart's lines already count against the buyer's request
 * (build_cart reserved them), so this equality is what counts the checkout's lines and
 * units against the session cap: a checkout can never add a unit the cart did not have.
 */
async function createCheckoutFor(
  ucp: UcpClient,
  vault: HandoffVault,
  state: SessionInternals,
  cart: {
    readonly cartRef: CartRef;
    readonly cartId: CartId;
    readonly shop: ShopDomain;
    readonly lines: readonly CartLine[];
  },
  context: ToolContext,
): Promise<ToolResult<StartCheckoutOutput>> {
  let checkout;
  try {
    checkout = await ucp.createCheckout(cart.shop, { cartId: cart.cartId }, callOptions(context));
  } catch (thrown) {
    return failFromThrown(thrown);
  }
  if (checkout.lines === undefined || !sameLines(cart.lines, checkout.lines)) {
    const refused = checkout;
    await cancelQuietly(() => ucp.cancelCheckout(refused.shop, refused.id, callOptions(context)));
    return fail("checkout_mismatch");
  }
  if (reportsUndeliverable(checkout.messages)) {
    // The handoff would lead the buyer to a checkout that cannot ship (T-05c): cancel the
    // checkout and the cart, and hand off nothing.
    const refused = checkout;
    await cancelQuietly(() => ucp.cancelCheckout(refused.shop, refused.id, callOptions(context)));
    await cancelQuietly(() => ucp.cancelCart(cart.shop, cart.cartId, callOptions(context)));
    markUndeliverable(state, context, cart.lines, cart.cartRef);
    return { ok: false, error: toolError("undeliverable", checkout.messages) };
  }
  const addressRequired = checkout.messages.some(
    (message) => message.code === ADDRESS_REQUIRED_CODE,
  );
  const base = {
    shop: cart.shop,
    ...(checkout.total !== undefined ? { total: checkout.total } : {}),
    ...(checkout.messages.length > 0 ? { merchantMessages: checkout.messages } : {}),
    ...(addressRequired ? { shippingNote: "address_required" as const } : {}),
  };
  const outcome = checkout.outcome;
  switch (outcome.kind) {
    case "escalation": {
      // The escalation's own continue_url, which core guarantees, always becomes a
      // handoff: the buyer must act, whatever the model does with the result.
      const handoff = handOff(state, vault, outcome.continueUrl, cart.shop, "checkout");
      return { ok: true, data: { ...base, outcome: "escalation", handoff } };
    }
    case "ready":
    case "incomplete": {
      const url = checkout.continueUrl;
      const handoff =
        url === undefined ? undefined : handOff(state, vault, url, cart.shop, "checkout");
      return {
        ok: true,
        data: {
          ...base,
          outcome: outcome.kind,
          ...(handoff !== undefined ? { handoff } : {}),
        },
      };
    }
    case "canceled":
    case "other":
      return { ok: true, data: { ...base, outcome: outcome.kind } };
  }
}

/**
 * Builds the Tote toolset over a UcpClient and a HandoffVault. The same definitions serve
 * the agent loop and, later, the MCP server. Sessions come from createSession.
 */
export function createToteTools(deps: ToolsetDeps): ToteToolset {
  const { ucp, vault } = deps;

  return {
    search: {
      name: "search",
      description:
        "Search the catalog. Without shop, searches the session's default catalog. shop must be a shop from an earlier result.",
      inputSchema: INPUT_SCHEMAS.search,
      async execute(input: SearchInput, context): Promise<ToolResult<SearchOutput>> {
        const state = sessionInternals(context.session);
        const valid = validateSearchInput(input);
        if (valid === undefined) return fail("invalid_input");
        let target: CatalogTarget = context.session.defaultSearchTarget;
        if (valid.shop !== undefined) {
          const shop = parseShopDomain(valid.shop);
          if (!shop.ok || !state.seenShops.has(shop.value)) return fail("unknown_shop");
          target = { kind: "shop", shop: shop.value };
        }
        let shipToCountry = shipToFromConstraints(context);
        if (valid.shipToCountry !== undefined) {
          const country = parseCountryCode(valid.shipToCountry);
          if (!country.ok) return fail("invalid_input");
          shipToCountry = country.value;
        }
        let page;
        try {
          page = await ucp.searchCatalog(
            {
              query: valid.query,
              target,
              limit: valid.limit ?? DEFAULT_SEARCH_LIMIT,
              ...(valid.priceMax !== undefined ? { priceMax: valid.priceMax } : {}),
              ...(shipToCountry !== undefined ? { shipToCountry } : {}),
            },
            callOptions(context),
          );
        } catch (thrown) {
          return failFromThrown(thrown);
        }
        recordProducts(state, page.products, target);
        if (shipToCountry !== undefined) {
          for (const product of page.products)
            state.productCountries.set(product.id, shipToCountry);
        }
        return {
          ok: true,
          // page.nextCursor is dropped on purpose: see SearchOutput.
          data: { candidates: page.products.map((product) => searchView(state, product)) },
        };
      },
    },

    get_product: {
      name: "get_product",
      description: "Get one product by a productId returned by an earlier search.",
      inputSchema: INPUT_SCHEMAS.get_product,
      async execute(input, context): Promise<ToolResult<CandidateView>> {
        const state = sessionInternals(context.session);
        const valid = validateGetProductInput(input);
        if (valid === undefined) return fail("invalid_input");
        const id = parseProductId(valid.productId);
        if (!id.ok || !state.seenProducts.has(id.value)) return fail("unknown_id");
        const target = state.productTargets.get(id.value) ?? context.session.defaultSearchTarget;
        // Same country as search, so the product page prices in the same currency (T-05d).
        const shipToCountry =
          shipToFromConstraints(context) ?? state.productCountries.get(id.value);
        let product;
        try {
          product = await ucp.getProduct(
            { id: id.value, target, ...(shipToCountry !== undefined ? { shipToCountry } : {}) },
            callOptions(context),
          );
        } catch (thrown) {
          // A response with messages and no product: this product is unavailable, which is
          // a normal outcome for the run, not a failure (T-05d).
          if (thrown instanceof UcpError && thrown.code === "invalid_response") {
            return fail("product_unavailable");
          }
          return failFromThrown(thrown);
        }
        recordProducts(state, [product], target, "product_page");
        const sized = await sizeFollowUp(ucp, state, context, product, {
          target,
          ...(shipToCountry !== undefined ? { shipToCountry } : {}),
        });
        // A result compare already gave for these variants used the search record; redo it
        // so the verdict follows the product page price and options.
        for (const variant of state.variants.values()) {
          if (variant.product.id !== product.id) continue;
          redo(state, context, variant.variant.id);
        }
        return { ok: true, data: stockView(state, candidateView(sized ?? product)) };
      },
    },

    compare: {
      name: "compare",
      description:
        "Check variants against the buyer's constraints. Tote decides met, unmet or unknown from catalog fields; ships-to is deferred, confirmed by the merchant after the buyer enters an address at checkout.",
      inputSchema: INPUT_SCHEMAS.compare,
      execute(input: CompareInput, context): Promise<ToolResult<CompareOutput>> {
        const state = sessionInternals(context.session);
        const valid = validateCompareInput(input);
        if (valid === undefined) return Promise.resolve(fail("invalid_input"));
        const results: ConstraintResult[] = [];
        const done = new Set<VariantId>();
        for (const raw of valid.variantIds) {
          const id = parseVariantId(raw);
          if (!id.ok) return Promise.resolve(fail("unknown_id"));
          if (done.has(id.value)) continue;
          done.add(id.value);
          const seen = state.variants.get(id.value);
          if (seen === undefined) return Promise.resolve(fail("unknown_id"));
          const shop = state.seenVariants.get(id.value);
          if (shop === undefined) return Promise.resolve(fail("unknown_shop"));
          if (state.rebound.has(id.value)) return Promise.resolve(fail("shop_mismatch"));
          const result = judge(state, context, seen, shop, id.value);
          state.results.set(id.value, result);
          results.push(result);
        }
        return Promise.resolve({ ok: true, data: { results } });
      },
    },

    build_cart: {
      name: "build_cart",
      description:
        "Create a cart in one shop from variants returned earlier. Variants that do not satisfy every constraint are refused unless acceptConstraintGaps is set and the run's policy allows it.",
      inputSchema: INPUT_SCHEMAS.build_cart,
      async execute(input: BuildCartInput, context): Promise<ToolResult<BuildCartOutput>> {
        const state = sessionInternals(context.session);
        const valid = validateBuildCartInput(input);
        if (valid === undefined) return fail("invalid_input");
        const shop = parseShopDomain(valid.shop);
        if (!shop.ok || !state.seenShops.has(shop.value)) return fail("unknown_shop");
        if (state.undeliverableOffers >= MAX_UNDELIVERABLE_OFFERS) {
          return fail("undeliverable_limit");
        }
        const lines: CartLine[] = [];
        const results: ConstraintResult[] = [];
        // The model's quantity is never used (lead decision on T-06 item 4): every line gets
        // the buyer's quantity, and the lines must fit the number of items the buyer asked
        // for across the session (linesFit, T-05h).
        const quantity = context.session.quantity;
        for (const line of valid.lines) {
          const id = parseVariantId(line.variantId);
          if (!id.ok) return fail("unknown_id");
          const seen = state.variants.get(id.value);
          if (seen === undefined) return fail("unknown_id");
          const bound = state.seenVariants.get(id.value);
          if (bound === undefined) return fail("unknown_shop");
          if (bound !== shop.value || state.rebound.has(id.value)) return fail("shop_mismatch");
          if (lines.some((existing) => existing.variantId === id.value)) {
            return fail("invalid_input");
          }
          // The store already said it cannot deliver this variant; no override changes that.
          if (state.undeliverable.has(id.value)) return fail("undeliverable");
          if (state.outOfStock.has(id.value)) return fail("out_of_stock");
          lines.push({ variantId: id.value, quantity });
          const result = judge(state, context, seen, bound, id.value);
          state.results.set(id.value, result);
          results.push(result);
        }
        // Checked here so the buyer is not asked about a gap for a cart that is refused anyway,
        // and again below, synchronously with the reservation, after the gate's await.
        if (!linesFit(state, context, lines)) return fail("quantity_exceeded");
        // A ship_to deferred to the merchant's checkout is not a gap (lead decision T-05e).
        const gaps = results.filter((result) => !cartable(result.verdict));
        const gate = await overrideGate(
          state,
          gaps,
          valid.acceptConstraintGaps === true,
          context.overridePolicy,
        );
        if (gate !== undefined) return fail(gate);
        if (!linesFit(state, context, lines)) return fail("quantity_exceeded");
        // Reserved before the await, so two concurrent calls cannot both fit; released on
        // every failure below.
        reserveLines(state, lines);
        const shipToCountry = shipToFromConstraints(context);
        let cart;
        let cartRef;
        try {
          cart = await ucp.createCart(
            shop.value,
            shipToCountry !== undefined ? { lines, context: { shipToCountry } } : { lines },
            callOptions(context),
          );
          if (!sameLines(lines, cart.lines)) {
            releaseLines(state, lines);
            const refused = cart;
            await cancelQuietly(() =>
              ucp.cancelCart(refused.shop, refused.id, callOptions(context)),
            );
            // Lines left out with the documented out-of-stock code are a stock outcome, not
            // a wrong cart (T-05f). Anything else stays cart_mismatch.
            const dropped = droppedVariants(lines, refused.lines);
            if (
              dropped !== undefined &&
              refused.messages.some((message) => message.code === OUT_OF_STOCK_CODE)
            ) {
              for (const variant of dropped) state.outOfStock.add(variant);
              for (const variant of dropped) redo(state, context, variant);
              return { ok: false, error: toolError("out_of_stock", refused.messages) };
            }
            return fail("cart_mismatch");
          }
          if (reportsUndeliverable(cart.messages)) {
            // markUndeliverable releases the lines reserved above.
            markUndeliverable(state, context, lines, undefined);
            const refused = cart;
            await cancelQuietly(() =>
              ucp.cancelCart(refused.shop, refused.id, callOptions(context)),
            );
            return { ok: false, error: toolError("undeliverable", refused.messages) };
          }
          // put throws for a cart id core did not mint or one already registered to another
          // shop; that is a ToolError like every other failure here, not a throw.
          cartRef = state.cartRefs.put(cart.id, cart.shop);
        } catch (thrown) {
          releaseLines(state, lines);
          return failFromThrown(thrown);
        }
        state.carts.set(cartRef, cart);
        let handoff;
        if (cart.continueUrl !== undefined) {
          handoff = handOff(state, vault, cart.continueUrl, cart.shop, "cart");
          state.cartHandoffs.set(cartRef, handoff);
        }
        return {
          ok: true,
          data: {
            cartRef,
            shop: cart.shop,
            ...(cart.total !== undefined ? { total: cart.total } : {}),
            ...(handoff !== undefined ? { handoff } : {}),
            constraintResults: results,
          },
        };
      },
    },

    start_checkout: {
      name: "start_checkout",
      description:
        "Start checkout for a cart built in this session, by the cartRef build_cart returned. Tote never completes a checkout: the buyer continues through the returned handoff.",
      inputSchema: INPUT_SCHEMAS.start_checkout,
      async execute(input: StartCheckoutInput, context): Promise<ToolResult<StartCheckoutOutput>> {
        const state = sessionInternals(context.session);
        const valid = validateStartCheckoutInput(input);
        if (valid === undefined) return fail("invalid_input");
        // The model's string is only a lookup key into refs this session issued; anything
        // else (a raw cart id, a ref from product text or another session) is unknown.
        const cartRef = issuedCartRef(state, valid.cartRef);
        const cart = cartRef === undefined ? undefined : state.cartRefs.resolve(cartRef);
        const built = cartRef === undefined ? undefined : state.carts.get(cartRef);
        if (cartRef === undefined || cart === undefined || built === undefined) {
          return fail("unknown_cart");
        }
        if (ucp.tier === "anonymous") return fail("checkout_requires_credentials");
        // One checkout per cart per session: a repeated call, whatever asked for it, gets
        // the stored result and handoff and never creates a second merchant checkout.
        const known = state.checkouts.get(cartRef);
        if (known !== undefined) return known;
        const pending = createCheckoutFor(
          ucp,
          vault,
          state,
          { ...cart, cartRef, lines: built.lines },
          context,
        );
        state.checkouts.set(cartRef, pending);
        const result = await pending;
        // A failure is not kept, so a retryable error (rate_limited) can be retried. A
        // mismatch is kept: a retry would only create and cancel another merchant checkout.
        if (
          !result.ok &&
          result.error.code !== "checkout_mismatch" &&
          result.error.code !== "undeliverable" &&
          state.checkouts.get(cartRef) === pending
        ) {
          state.checkouts.delete(cartRef);
        }
        return result;
      },
    },
  };
}
