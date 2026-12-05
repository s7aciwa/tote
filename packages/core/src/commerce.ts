/**
 * Cart MCP and Checkout MCP wire shapes: request building with PUT semantics and response
 * parsing (ADR-001 decisions 4, 6 and 7). Internal to core.
 *
 * Sources (fetched 2026-11-12):
 * - Cart MCP: https://shopify.dev/docs/agents/carts-and-checkout/cart-mcp
 * - Checkout MCP: https://shopify.dev/docs/agents/carts-and-checkout/checkout-mcp
 * - Checkout errors: https://shopify.dev/docs/agents/carts-and-checkout/checkout-errors
 *
 * The Cart MCP page shows cart results under result.structuredContent.cart, but the live
 * create_cart result of 2026-11-20 (T-04c) has the cart fields directly under
 * result.structuredContent, next to ucp; cartRecord accepts both. Checkout results sit
 * directly under result.structuredContent. Both pages show every field used here.
 */
import { UcpError } from "./errors.js";
import type {
  Cart,
  CartId,
  CartInput,
  CartLine,
  Checkout,
  CheckoutId,
  CheckoutInput,
  CheckoutOutcome,
  ContinueUrl,
  MerchantMessage,
  Money,
  ShopDomain,
  VariantId,
} from "./index.js";
import { getArray, getRecord, getString, isRecord, type JsonRecord } from "./json.js";
import { checkSignedMinorUnits, moneyFromMinorUnits } from "./money.js";
import {
  parseCartId,
  parseCheckoutId,
  parseCountryCode,
  parseVariantId,
  tryParse,
} from "./parsers.js";
import { createRedacted, registerUrlSecret } from "./redacted.js";
import { makeUntrustedText } from "./untrusted.js";

/** Smallest and largest quantity per line (LineQuantityRange). */
export const LINE_QUANTITY_MIN = 1;
export const LINE_QUANTITY_MAX = 10;
/** Most lines core sends in one cart or checkout. Tote's own bound. */
export const MAX_LINES = 50;
/** Longest region or postal code core sends. Tote's own bound. */
const MAX_CONTEXT_FIELD = 64;
/** Longest attribution value core keeps and resends. Tote's own bound. */
const MAX_ATTRIBUTION_VALUE = 256;

/**
 * Attribution keys documented for create_cart on the Cart MCP page. Core keeps only these
 * from a response and resends them on update, so an update never drops attribution.
 */
const ATTRIBUTION_KEYS = [
  "referring_domain",
  "click_id_tag",
  "click_id_value",
  "activity_id_tag",
  "activity_id_value",
  "utm_campaign",
  "utm_source",
  "utm_medium",
  "utm_content",
  "utm_term",
] as const;

/** Wire context: address_country, address_region and postal_code (Cart MCP create_cart). */
export type WireContext = Readonly<Record<string, string>>;
/** Wire attribution, limited to ATTRIBUTION_KEYS. */
export type WireAttribution = Readonly<Record<string, string>>;

/**
 * What core keeps between calls to rebuild a full-state PUT (ADR-001 decision 4). Only
 * request-side fields: never continue_url, totals, messages, expires_at, ucp or line ids.
 */
export interface MutableState {
  readonly shop: ShopDomain;
  readonly context: WireContext | undefined;
  readonly attribution: WireAttribution | undefined;
}

/** Cart state, plus server line ids mapped to variants, used only to read later responses. */
export interface CartState extends MutableState {
  readonly lineVariants: ReadonlyMap<string, VariantId>;
}

function invalidInput(message: string, hint: string): UcpError {
  return new UcpError("invalid_input", { message, hint });
}

function invalidResponse(message: string): UcpError {
  return new UcpError("invalid_response", { message });
}

/**
 * Checks caller lines: a list of at most MAX_LINES entries, each a core VariantId and an
 * integer quantity in LineQuantityRange, no variant twice. Runs before any request.
 */
export function checkLines(lines: unknown, allowEmpty: boolean): CartLine[] {
  if (!Array.isArray(lines)) {
    throw invalidInput("lines is not a list.", "Pass lines as [{ variantId, quantity }].");
  }
  const entries: unknown[] = lines;
  if ((!allowEmpty && entries.length === 0) || entries.length > MAX_LINES) {
    throw invalidInput(
      `A cart needs 1 to ${String(MAX_LINES)} lines.`,
      "Add at least one variant, or split very large carts.",
    );
  }
  const seen = new Set<string>();
  return entries.map((entry) => {
    const variantId = isRecord(entry) ? tryParse(parseVariantId, entry["variantId"]) : undefined;
    if (variantId === undefined) {
      throw invalidInput(
        "A line has no valid variant id.",
        "Use a variant id returned by a catalog result.",
      );
    }
    const quantity = isRecord(entry) ? entry["quantity"] : undefined;
    if (
      typeof quantity !== "number" ||
      !Number.isSafeInteger(quantity) ||
      quantity < LINE_QUANTITY_MIN ||
      quantity > LINE_QUANTITY_MAX
    ) {
      throw invalidInput(
        `A line quantity must be an integer from ${String(LINE_QUANTITY_MIN)} to ${String(LINE_QUANTITY_MAX)}.`,
        "Fix the quantity of the line.",
      );
    }
    if (seen.has(variantId)) {
      throw invalidInput(
        "The same variant appears on two lines.",
        "Put the whole quantity on one line.",
      );
    }
    seen.add(variantId);
    return { variantId, quantity };
  });
}

/** Lines in the wire shape { item: { id }, quantity }, with no server line ids. */
export function wireLines(lines: readonly CartLine[]): JsonRecord[] {
  return lines.map((line) => ({ item: { id: line.variantId }, quantity: line.quantity }));
}

function contextField(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_CONTEXT_FIELD ||
    !/^[\p{L}\p{N} -]+$/u.test(value)
  ) {
    throw invalidInput(
      `context.${name} is not a short region or postal code.`,
      "Use letters, digits, spaces or hyphens, at most 64 characters.",
    );
  }
  return value;
}

/** CartInput.context in the wire shape, or undefined when the caller gave none. */
export function wireCartContext(context: CartInput["context"]): WireContext | undefined {
  if (context === undefined) return undefined;
  if (!isRecord(context)) {
    throw invalidInput("context is not an object.", "Pass { shipToCountry, region, postalCode }.");
  }
  const country =
    context.shipToCountry === undefined ? undefined : parseCountryCode(context.shipToCountry);
  const region = contextField(context.region, "region");
  const postal = contextField(context.postalCode, "postalCode");
  return {
    ...(country !== undefined ? { address_country: country } : {}),
    ...(region !== undefined ? { address_region: region } : {}),
    ...(postal !== undefined ? { postal_code: postal } : {}),
  };
}

/** CheckoutInput.shipToCountry in the wire context shape. */
export function wireCheckoutContext(
  shipToCountry: CheckoutInput["shipToCountry"],
): WireContext | undefined {
  if (shipToCountry === undefined) return undefined;
  return { address_country: parseCountryCode(shipToCountry) };
}

/**
 * The cart object of create_cart and update_cart. update_cart replaces the whole cart
 * (Cart MCP: omitting line_items or context removes them), so the caller passes the context
 * and attribution to keep. Response-only fields are never part of this object.
 */
export function buildCartObject(
  lines: readonly CartLine[],
  context: WireContext | undefined,
  attribution: WireAttribution | undefined,
): JsonRecord {
  return {
    line_items: wireLines(lines),
    ...(context !== undefined ? { context } : {}),
    ...(attribution !== undefined ? { attribution } : {}),
  };
}

/**
 * The checkout object of update_checkout. Full replacement: line_items, context and
 * attribution only. Never buyer, payment, fulfillment, totals, messages, links, status,
 * continue_url or any other response field (Checkout MCP update_checkout: remove
 * response-only fields such as checkout.buyer.country_code and
 * checkout.payment.instruments[].display before sending).
 */
export function buildCheckoutObject(
  lines: readonly CartLine[],
  context: WireContext | undefined,
  attribution: WireAttribution | undefined,
): JsonRecord {
  return buildCartObject(lines, context, attribution);
}

/**
 * Lifts continue_url into a ContinueUrl registered with the log scrubber, together with the
 * forms it may take in merchant text (registerUrlSecret). Refuses a value
 * that is not a plain https URL (Checkout MCP: require https). Registration happens before
 * any merchant message is read, so a copy of the URL inside a message is scrubbed.
 */
export function parseContinueUrl(value: unknown): ContinueUrl | undefined {
  if (value === undefined) return undefined;
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (url === null || url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    throw invalidResponse("continue_url is not a plain https URL.");
  }
  // Register the whole set first, all or none, then mint the value (already registered).
  registerUrlSecret(value as string);
  const continueUrl = createRedacted(value as string) as ContinueUrl;
  return continueUrl;
}

const MESSAGE_CODE = /^[a-z0-9_]{1,64}$/;

/**
 * Parses messages[] into MerchantMessage values. content becomes UntrustedText through
 * makeUntrustedText, which drops hidden characters, scrubs registered secrets (the
 * continue_url and its forms, cart and checkout ids and their keys, tokens, the buyer IP)
 * and URL query strings, sanitizes, and scrubs again.
 * A code outside a short snake_case form becomes "unknown".
 */
export function parseMessages(raw: JsonRecord): MerchantMessage[] {
  const messages: MerchantMessage[] = [];
  for (const entry of getArray(raw, "messages") ?? []) {
    if (!isRecord(entry)) continue;
    const code = getString(entry, "code");
    const content = getString(entry, "content") ?? "";
    messages.push({
      code: code !== undefined && MESSAGE_CODE.test(code) ? code : "unknown",
      content: makeUntrustedText(content, "message"),
    });
  }
  return messages;
}

function currencyOf(raw: JsonRecord): string | undefined {
  const currency = raw["currency"];
  if (currency === undefined) return undefined;
  if (typeof currency !== "string") throw invalidResponse("currency is not a string.");
  return currency;
}

/**
 * Parses a totals[] list ({ type, amount, display_text }) with the enclosing currency.
 * An amount with no enclosing currency fails with invalid_response (ADR-001 decision 6).
 * subtotal and total must not be negative; other types may be (checkSignedMinorUnits).
 */
function parseTotals(
  totals: readonly unknown[] | undefined,
  currency: string | undefined,
): { subtotal?: Money; total?: Money } {
  const out: { subtotal?: Money; total?: Money } = {};
  for (const entry of totals ?? []) {
    if (!isRecord(entry) || entry["amount"] === undefined) continue;
    const type = entry["type"];
    if (type !== "subtotal" && type !== "total") {
      checkSignedMinorUnits(entry["amount"], currency);
      continue;
    }
    const amount = moneyFromMinorUnits(entry["amount"], currency);
    if (type === "subtotal") out.subtotal = amount;
    else out.total = amount;
  }
  return out;
}

function parseAttribution(raw: JsonRecord): WireAttribution | undefined {
  const attribution = getRecord(raw, "attribution");
  if (attribution === undefined) return undefined;
  const kept: Record<string, string> = {};
  for (const key of ATTRIBUTION_KEYS) {
    const value = getString(attribution, key);
    if (value !== undefined && value.length <= MAX_ATTRIBUTION_VALUE) kept[key] = value;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

function quantityOf(line: JsonRecord): number {
  const quantity = line["quantity"];
  if (typeof quantity !== "number" || !Number.isSafeInteger(quantity) || quantity < 0) {
    throw invalidResponse("A line quantity is not a non-negative integer.");
  }
  return quantity;
}

/**
 * True when a line_items key appears anywhere inside a line object. Documented Cart MCP and
 * Checkout MCP lines are flat; a nested line_items array would carry units the parser does
 * not count (T-06 critic re-check 2, item 4). Iterative, so deep nesting cannot overflow
 * the stack.
 */
function hasNestedLineItems(line: JsonRecord): boolean {
  const pending: unknown[] = [line];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (Array.isArray(next)) {
      pending.push(...(next as unknown[]));
    } else if (isRecord(next)) {
      if (Object.hasOwn(next, "line_items")) return true;
      pending.push(...Object.values(next));
    }
  }
  return false;
}

interface ParsedLines {
  readonly lines: CartLine[];
  readonly lineVariants: Map<string, VariantId>;
}

/**
 * Parses line_items[]. Each bare item.price and each line totals amount needs the enclosing
 * currency. A line without item.id (the quantity-adjusted outcome) takes its variant from
 * an earlier response with the same line id. A line whose variant cannot be resolved
 * either way fails the whole response with invalid_response; it is never skipped. A line
 * that carries its own line_items, at any depth, fails the same way.
 */
function parseLines(
  raw: JsonRecord,
  currency: string | undefined,
  known: ReadonlyMap<string, VariantId>,
): ParsedLines {
  const lines: CartLine[] = [];
  const lineVariants = new Map<string, VariantId>();
  for (const entry of getArray(raw, "line_items") ?? []) {
    if (!isRecord(entry)) throw invalidResponse("A line item is not an object.");
    if (hasNestedLineItems(entry)) throw invalidResponse("A line item has nested line_items.");
    const item = getRecord(entry, "item");
    if (item !== undefined && item["price"] !== undefined) {
      moneyFromMinorUnits(item["price"], currency);
    }
    parseTotals(getArray(entry, "totals"), currency);
    const quantity = quantityOf(entry);
    const lineId = getString(entry, "id");
    const fromItem = item === undefined ? undefined : tryParse(parseVariantId, item["id"]);
    const variantId = fromItem ?? (lineId !== undefined ? known.get(lineId) : undefined);
    if (variantId === undefined) {
      // Never skip a line: a skipped line would hide units from the line check before the
      // handoff (T-06 critic re-check, item 2).
      throw invalidResponse("A line item has no variant id Tote can resolve.");
    }
    if (lineId !== undefined) lineVariants.set(lineId, variantId);
    lines.push({ variantId, quantity });
  }
  return { lines, lineVariants };
}

/**
 * The cart object of a cart tool result. structuredContent.cart when the key is present
 * (the Cart MCP docs shape); a "cart" key that is not an object fails. Without the key,
 * structuredContent itself when it has an id or line_items (the live shape observed on
 * 2026-11-20). Anything else is undefined, so the caller fails closed.
 */
function cartRecord(content: JsonRecord): JsonRecord | undefined {
  if (Object.hasOwn(content, "cart")) return getRecord(content, "cart");
  if (Object.hasOwn(content, "id") || Object.hasOwn(content, "line_items")) return content;
  return undefined;
}

/** A parsed cart and the request-side state to keep for the next full-state update. */
export interface ParsedCart {
  readonly cart: Cart;
  readonly state: CartState;
}

/**
 * Parses result.structuredContent of a cart tool, in either shape (see cartRecord).
 * continue_url is lifted first. The cart id
 * comes from the response, or from the request when the response has none (get_cart
 * not found). Responses without money fields parse without a currency (ADR-001 decision 6).
 */
export function parseCartResult(
  content: JsonRecord,
  shop: ShopDomain,
  requestedId: CartId | undefined,
  previous: CartState | undefined,
  context: WireContext | undefined,
): ParsedCart {
  const raw = cartRecord(content);
  if (raw === undefined) throw invalidResponse("The cart result has no cart object.");
  const continueUrl = parseContinueUrl(raw["continue_url"]);
  const id = raw["id"] === undefined ? requestedId : tryParse(parseCartId, raw["id"]);
  if (id === undefined) throw invalidResponse("The cart result has no valid cart id.");
  const currency = currencyOf(raw);
  const { lines, lineVariants } = parseLines(raw, currency, previous?.lineVariants ?? new Map());
  const { subtotal, total } = parseTotals(getArray(raw, "totals"), currency);
  const messages = parseMessages(raw);
  const attribution = parseAttribution(raw) ?? previous?.attribution;
  return {
    cart: {
      id,
      shop,
      lines,
      ...(subtotal !== undefined ? { subtotal } : {}),
      ...(total !== undefined ? { total } : {}),
      ...(continueUrl !== undefined ? { continueUrl } : {}),
      messages,
    },
    state: { shop, context, attribution, lineVariants },
  };
}

/**
 * The cart id of a create_cart result, when the result has one that parseCartId accepts,
 * whether or not the rest of the result parses. The client uses it to cancel a cart that
 * Shopify created but Tote rejected (T-06 critic re-check 2, item 3).
 */
export function cartIdOfResult(content: JsonRecord): CartId | undefined {
  const raw = cartRecord(content);
  return raw === undefined ? undefined : tryParse(parseCartId, raw["id"]);
}

/**
 * The checkout id of a checkout result that failed to parse, when parseCheckoutId accepts
 * it, so the client can cancel the checkout Shopify created (T-06 critic re-check 3, LOW 2).
 */
export function checkoutIdOfResult(content: JsonRecord): CheckoutId | undefined {
  return tryParse(parseCheckoutId, content["id"]);
}

const STATUS = /^[a-z_]{1,64}$/;

/**
 * Derives the typed outcome from the raw status. "requires_escalation" without a
 * continue_url fails with invalid_response: the Checkout MCP page directs the buyer to
 * continue_url for that status, so an escalation without a handoff is unusable.
 */
export function checkoutOutcome(
  status: string,
  continueUrl: ContinueUrl | undefined,
): CheckoutOutcome {
  switch (status) {
    case "requires_escalation":
      if (continueUrl === undefined) {
        throw invalidResponse("The checkout requires escalation but has no continue_url.");
      }
      return { kind: "escalation", continueUrl };
    case "ready_for_complete":
      return { kind: "ready" };
    case "incomplete":
      return { kind: "incomplete" };
    case "canceled":
      return { kind: "canceled" };
    default:
      return { kind: "other", status };
  }
}

/** A parsed checkout and the request-side state to keep for the next full replacement. */
export interface ParsedCheckout {
  readonly checkout: Checkout;
  readonly state: MutableState;
}

/**
 * Parses result.structuredContent of a checkout tool (flat, no "checkout" wrapper).
 * status "requires_escalation" without a continue_url fails with invalid_response: the
 * Checkout MCP page directs the buyer to continue_url for that status, so an escalation
 * without a handoff is unusable. A result with no checkout id (Checkout errors page,
 * "Checkout not created") fails with tool_error carrying the merchant messages.
 */
export function parseCheckoutResult(
  content: JsonRecord,
  shop: ShopDomain,
  requestedId: CheckoutId | undefined,
  previous: MutableState | undefined,
  context: WireContext | undefined,
): ParsedCheckout {
  const continueUrl = parseContinueUrl(content["continue_url"]);
  const id = content["id"] === undefined ? requestedId : parseCheckoutId(content["id"]);
  const messages = parseMessages(content);
  if (id === undefined) {
    throw new UcpError("tool_error", {
      message: "Shopify did not create the checkout.",
      hint: "Read the merchant messages; start a new cart if the items cannot be bought.",
      merchantMessages: messages,
    });
  }
  const status = getString(content, "status");
  if (status === undefined || !STATUS.test(status)) {
    throw invalidResponse("The checkout status is missing or malformed.");
  }
  const outcome = checkoutOutcome(status, continueUrl);
  const currency = currencyOf(content);
  const { lines } = parseLines(content, currency, new Map());
  const { total } = parseTotals(getArray(content, "totals"), currency);
  const attribution = parseAttribution(content) ?? previous?.attribution;
  return {
    checkout: {
      id,
      shop,
      status,
      outcome,
      lines,
      ...(total !== undefined ? { total } : {}),
      ...(continueUrl !== undefined ? { continueUrl } : {}),
      messages,
    },
    state: { shop, context, attribution },
  };
}
