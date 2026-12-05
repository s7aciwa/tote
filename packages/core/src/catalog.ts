import {
  parseDescriptionText,
  parseImages,
  parseLinkOnHosts,
  parseRating,
  parseSeller,
  urlHost,
} from "./catalog-display.js";
import { UcpError } from "./errors.js";
import type {
  CatalogPage,
  CatalogSearchQuery,
  CountryCode,
  GetProductRequest,
  Money,
  Product,
  ProductOption,
  ProductOptionValue,
  SelectedOption,
  ShopDomain,
  UntrustedText,
  Variant,
} from "./index.js";
import { getArray, getRecord, getString, isRecord, type JsonRecord } from "./json.js";
import { checkOutboundMoney, parseMoneyObject } from "./money.js";
import {
  parseCountryCode,
  parseShopDomain,
  parseVariantId,
  parseProductId,
  tryParse,
} from "./parsers.js";
import { scrubString } from "./redacted.js";
import { makeUntrustedText, sanitizeUntrusted } from "./untrusted.js";

/** Page size limits of search_catalog (R-02, evidence 8). */
export const PAGE_LIMIT_MIN = 1;
export const PAGE_LIMIT_MAX = 50;
/** Deepest result Shopify paginates to. */
export const MAX_PAGINATION_DEPTH = 1000;
/** Ids per lookup_catalog call (Global Catalog page, catalog.ids 1 to 50). */
export const LOOKUP_BATCH_SIZE = 50;
/**
 * Most ids one lookupCatalog call accepts: 20 batches. Tote's own cap, so one tool input
 * cannot hold the Anonymous 1 per second limit for minutes.
 */
export const LOOKUP_MAX_IDS = 1000;
/** Longest search query core sends. Tote's own bound. */
export const MAX_QUERY_LENGTH = 1000;

const SHOP_SELLER_PREFIX = "gid://shopify/Shop/";
const EXTERNAL_SELLER_PREFIX = "gid://catalog/ExternalMerchant/";
const EXTERNAL_ID_PREFIX = "gid://catalog/";

function invalidInput(message: string, hint: string): UcpError {
  return new UcpError("invalid_input", { message, hint });
}

/** Clamps a requested page size to 1..50, and to what is left of the 1,000-result depth. */
export function clampPageLimit(limit: number | undefined, depth: number): number | undefined {
  const remaining = MAX_PAGINATION_DEPTH - depth;
  if (limit === undefined) return remaining < 10 ? Math.max(PAGE_LIMIT_MIN, remaining) : undefined;
  const whole = Number.isFinite(limit) ? Math.floor(limit) : PAGE_LIMIT_MIN;
  return Math.max(
    PAGE_LIMIT_MIN,
    Math.min(PAGE_LIMIT_MAX, whole, Math.max(PAGE_LIMIT_MIN, remaining)),
  );
}

/** The minor-unit price filter and its currency, or nothing when the currencies differ. */
export function buildPriceFilter(
  priceMin: Money | undefined,
  priceMax: Money | undefined,
): { readonly price?: { min?: number; max?: number }; readonly currency?: string } {
  const min = priceMin === undefined ? undefined : checkOutboundMoney(priceMin);
  const max = priceMax === undefined ? undefined : checkOutboundMoney(priceMax);
  if (min !== undefined && max !== undefined && min.currency !== max.currency) return {};
  const currency = min?.currency ?? max?.currency;
  if (currency === undefined) return {};
  return {
    price: {
      ...(min !== undefined ? { min: min.minorUnits } : {}),
      ...(max !== undefined ? { max: max.minorUnits } : {}),
    },
    currency,
  };
}

function checkQueryText(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length === 0 || text.length > MAX_QUERY_LENGTH) {
    throw invalidInput(
      `The search query must be 1 to ${String(MAX_QUERY_LENGTH)} characters.`,
      "Pass a short description of the product.",
    );
  }
  return text;
}

function optionalCountry(value: unknown): CountryCode | undefined {
  return value === undefined ? undefined : parseCountryCode(value);
}

/**
 * The catalog object of search_catalog. Global Catalog requests always carry
 * sources ["shopify"]; Storefront Catalog requests do not, because the extension page lists
 * catalog.sources for Global Catalog only.
 */
export function buildSearchCatalog(
  query: CatalogSearchQuery,
  isGlobal: boolean,
  limit: number | undefined,
): JsonRecord {
  const text = checkQueryText(query.query);
  const country = optionalCountry(query.shipToCountry);
  const { price, currency } = buildPriceFilter(query.priceMin, query.priceMax);
  if (
    query.cursor !== undefined &&
    (typeof query.cursor !== "string" || query.cursor.length === 0)
  ) {
    throw invalidInput(
      "The cursor is not a non-empty string.",
      "Pass nextCursor from a previous page.",
    );
  }
  const context = {
    ...(country !== undefined ? { address_country: country } : {}),
    ...(currency !== undefined ? { currency } : {}),
  };
  const pagination = {
    ...(limit !== undefined ? { limit } : {}),
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
  };
  return {
    query: text,
    ...(isGlobal ? { sources: ["shopify"] } : {}),
    ...(price !== undefined ? { filters: { price } } : {}),
    ...(Object.keys(context).length > 0 ? { context } : {}),
    ...(Object.keys(pagination).length > 0 ? { pagination } : {}),
  };
}

/**
 * A selection made of UntrustedText core minted from product.options or product.selected:
 * the raw Shopify name and label. UntrustedText from anywhere else is refused, so a label
 * from a title or a merchant message can never be sent. undefined for a plain selection.
 */
function mintedSelection(entry: unknown): { name: string; label: string } | undefined {
  if (!isRecord(entry)) return undefined;
  const name: unknown = entry["name"];
  const label: unknown = entry["label"];
  if (typeof name !== "object" || name === null) return undefined;
  if (typeof label !== "object" || label === null) {
    throw invalidInput(
      "A selection with an UntrustedText name needs an UntrustedText label.",
      "Pass a SelectedOption from Product.options or Product.selected.",
    );
  }
  const rawName = selectionText.get(name);
  const rawLabel = selectionText.get(label);
  if (rawName === undefined || rawLabel === undefined) {
    throw invalidInput(
      "The selection is not an option name and label core returned in Product.options or Product.selected.",
      "Select only option values from a get_product response, or pass { name, value } strings.",
    );
  }
  return { name: rawName, label: rawLabel };
}

/** The catalog object of get_product. Selections go out as catalog.selected { name, label }. */
export function buildGetProductCatalog(request: GetProductRequest): JsonRecord {
  const id = parseProductId(request.id);
  const country = optionalCountry(request.shipToCountry);
  const selections: unknown = request.selections;
  let selected: { name: string; label: string }[] | undefined;
  if (selections !== undefined) {
    if (!Array.isArray(selections)) {
      throw invalidInput("selections is not a list.", 'Pass [{ name: "Size", value: "44" }].');
    }
    const entries: unknown[] = selections;
    selected = entries.map((entry) => {
      const minted = mintedSelection(entry);
      if (minted !== undefined) return minted;
      const name = isRecord(entry) ? getString(entry, "name") : undefined;
      const value = isRecord(entry) ? getString(entry, "value") : undefined;
      if (
        name === undefined ||
        value === undefined ||
        name.length === 0 ||
        name.length > 100 ||
        value.length > 100
      ) {
        throw invalidInput(
          "A selection needs a name and a value of at most 100 characters.",
          'Pass { name: "Size", value: "44" }.',
        );
      }
      return { name, label: value };
    });
  }
  return {
    id,
    ...(selected !== undefined && selected.length > 0 ? { selected } : {}),
    ...(country !== undefined ? { context: { address_country: country } } : {}),
  };
}

/** Where a catalog response came from, which decides how Variant.shop is set. */
export type CatalogSource =
  { readonly kind: "global" } | { readonly kind: "shop"; readonly shop: ShopDomain };

function untrustedField(
  record: JsonRecord,
  key: string,
  kind: "title" | "option",
): UntrustedText | undefined {
  const value = getString(record, key);
  return value === undefined ? undefined : makeUntrustedText(value, kind);
}

function parseOptions(variant: JsonRecord): Variant["options"] {
  const options: { name: UntrustedText; value: UntrustedText }[] = [];
  for (const entry of getArray(variant, "options") ?? []) {
    if (!isRecord(entry)) continue;
    const name = untrustedField(entry, "name", "option");
    const value = untrustedField(entry, "label", "option");
    if (name !== undefined && value !== undefined) options.push({ name, value });
  }
  return options;
}

/** Longest option name or label core sends back in catalog.selected. */
const SELECTION_TEXT_MAX = 100;
/** Most product options and values per option kept from one response. */
const MAX_PRODUCT_OPTIONS = 20;
const MAX_OPTION_VALUES = 100;

/**
 * The raw Shopify text behind each option name and label core minted from product.options
 * or product.selected. UntrustedText holds sanitized text, which can differ from what
 * Shopify wrote, so a selection is sent with the raw text from here. Module-private: only
 * buildGetProductCatalog reads it (T-03d).
 */
const selectionText = new WeakMap<object, string>();

/** An option name or label as UntrustedText, kept for selections when it is short enough. */
function selectableField(record: JsonRecord, key: string): UntrustedText | undefined {
  const raw = getString(record, key);
  if (raw === undefined) return undefined;
  const text = makeUntrustedText(raw, "option");
  if (raw.length > 0 && raw.length <= SELECTION_TEXT_MAX) selectionText.set(text, raw);
  return text;
}

function optionalBoolean(record: JsonRecord, key: string): { [key: string]: boolean } {
  const value = record[key];
  return typeof value === "boolean" ? { [key]: value } : {};
}

/**
 * product.options[] of get_product: { name, values: [{ label, available, exists }] }. Only
 * those documented fields are read (swatch and anything else are ignored). Malformed
 * entries are skipped.
 */
function parseProductOptions(product: JsonRecord): ProductOption[] | undefined {
  const raw = getArray(product, "options");
  if (raw === undefined) return undefined;
  const options: ProductOption[] = [];
  for (const entry of raw.slice(0, MAX_PRODUCT_OPTIONS)) {
    if (!isRecord(entry)) continue;
    const name = selectableField(entry, "name");
    if (name === undefined) continue;
    const values: ProductOptionValue[] = [];
    for (const value of (getArray(entry, "values") ?? []).slice(0, MAX_OPTION_VALUES)) {
      if (!isRecord(value)) continue;
      const label = selectableField(value, "label");
      if (label === undefined) continue;
      values.push({
        label,
        ...optionalBoolean(value, "available"),
        ...optionalBoolean(value, "exists"),
      });
    }
    options.push({ name, values });
  }
  return options;
}

/** product.selected[] of get_product: { name, label }. Malformed entries are skipped. */
function parseSelected(product: JsonRecord): SelectedOption[] | undefined {
  const raw = getArray(product, "selected");
  if (raw === undefined) return undefined;
  const selected: SelectedOption[] = [];
  for (const entry of raw.slice(0, MAX_PRODUCT_OPTIONS)) {
    if (!isRecord(entry)) continue;
    const name = selectableField(entry, "name");
    const label = selectableField(entry, "label");
    if (name !== undefined && label !== undefined) selected.push({ name, label });
  }
  return selected;
}

function isExternal(variant: JsonRecord): boolean {
  const sellerId = getString(getRecord(variant, "seller") ?? {}, "id");
  const id = getString(variant, "id");
  return (
    variant["source"] === "external" ||
    (sellerId !== undefined && sellerId.startsWith(EXTERNAL_SELLER_PREFIX)) ||
    (id !== undefined && id.startsWith(EXTERNAL_ID_PREFIX))
  );
}

/**
 * The selling shop of a variant (ADR-001 decision 8, point 4). Global Catalog: seller.domain
 * after the ShopDomain parser, only when seller.id is a gid://shopify/Shop/ GID. Storefront
 * Catalog: the shop the request went to. Never from url, seller.url or checkout_url.
 */
function variantShop(variant: JsonRecord, source: CatalogSource): ShopDomain | undefined {
  if (source.kind === "shop") return source.shop;
  const seller = getRecord(variant, "seller");
  if (seller === undefined) return undefined;
  const sellerId = getString(seller, "id");
  if (sellerId === undefined || !sellerId.startsWith(SHOP_SELLER_PREFIX)) return undefined;
  return tryParse(parseShopDomain, seller["domain"]);
}

type VariantResult = Variant | "external" | undefined;

function parseVariant(raw: unknown, source: CatalogSource): VariantResult {
  if (!isRecord(raw)) return undefined;
  if (isExternal(raw)) return "external";
  const id = tryParse(parseVariantId, raw["id"]);
  const title = untrustedField(raw, "title", "title");
  if (id === undefined || title === undefined || raw["price"] === undefined) return undefined;
  const price = parseMoneyObject(raw["price"]);
  const availability = getRecord(raw, "availability");
  const available = availability?.["available"];
  const shop = variantShop(raw, source);
  const seller = parseSeller(raw);
  const url = parseLinkOnHosts(raw["url"], new Set(variantHosts(shop, seller)));
  return {
    id,
    ...(shop !== undefined ? { shop } : {}),
    title,
    options: parseOptions(raw),
    price,
    available: typeof available === "boolean" ? available : "unknown",
    ...(seller !== undefined ? { seller } : {}),
    ...(url !== undefined ? { url } : {}),
  };
}

/**
 * Hosts a product link of this offer may point at (T-19): the shop (seller.domain, often
 * the myshopify domain) and the host of seller.url (the storefront, often the public
 * domain). A link to any other host is dropped.
 */
function variantHosts(shop: ShopDomain | undefined, seller: Variant["seller"]): string[] {
  return [
    ...(shop !== undefined ? [shop] : []),
    ...(seller?.url !== undefined ? [urlHost(seller.url)] : []),
  ];
}

/** Parse result of one product: dropped when malformed or when it only has external offers. */
export interface ParsedProduct {
  readonly product: Product | undefined;
  /** Shops set as Variant.shop, for the discovered endpoint policy. */
  readonly shops: readonly ShopDomain[];
}

/**
 * Parses one catalog product. Merchant text becomes UntrustedText; external offers are
 * dropped; a malformed variant is dropped; a money object without a currency or with an
 * unknown currency fails the call with invalid_response.
 */
export function parseProduct(raw: unknown, source: CatalogSource): ParsedProduct {
  if (!isRecord(raw)) return { product: undefined, shops: [] };
  const id = tryParse(parseProductId, raw["id"]);
  const title = untrustedField(raw, "title", "title");
  if (id === undefined || title === undefined) return { product: undefined, shops: [] };
  const variants: Variant[] = [];
  let external = 0;
  for (const entry of getArray(raw, "variants") ?? []) {
    const variant = parseVariant(entry, source);
    if (variant === "external") external += 1;
    else if (variant !== undefined) variants.push(variant);
  }
  if (variants.length === 0 && external > 0) return { product: undefined, shops: [] };
  const description = parseDescriptionText(raw);
  const hosts = new Set(variants.flatMap((variant) => variantHosts(variant.shop, variant.seller)));
  const url = parseLinkOnHosts(raw["url"], hosts);
  const images = parseImages(raw);
  const rating = parseRating(raw);
  const options = parseProductOptions(raw);
  const selected = parseSelected(raw);
  const shops = variants.flatMap((variant) => (variant.shop !== undefined ? [variant.shop] : []));
  return {
    product: {
      id,
      title,
      ...(description !== undefined ? { description } : {}),
      ...(url !== undefined ? { url } : {}),
      ...(images !== undefined ? { images } : {}),
      ...(rating !== undefined ? { rating } : {}),
      variants,
      ...(options !== undefined ? { options } : {}),
      ...(selected !== undefined ? { selected } : {}),
    },
    shops,
  };
}

/** Parses a list of products, collecting the shops they name. */
export function parseProducts(
  raw: readonly unknown[],
  source: CatalogSource,
): { readonly products: Product[]; readonly shops: ShopDomain[] } {
  const products: Product[] = [];
  const shops: ShopDomain[] = [];
  for (const entry of raw) {
    const parsed = parseProduct(entry, source);
    if (parsed.product !== undefined) products.push(parsed.product);
    shops.push(...parsed.shops);
  }
  return { products, shops };
}

/** Reads structuredContent.products, which search and lookup both return. */
export function requireProducts(content: JsonRecord): readonly unknown[] {
  const products = getArray(content, "products");
  if (products === undefined) {
    throw new UcpError("invalid_response", {
      message: "The catalog response has no products list.",
    });
  }
  return products;
}

/** An opaque pagination token: URL-safe and base64 characters, at most 512 of them. */
const CURSOR = /^[A-Za-z0-9_\-+/=.:~]{1,512}$/;

/**
 * True when a merchant cursor may be kept as CatalogPage.nextCursor: a plain token that the
 * title sanitizer and the secret scrubber both leave unchanged (T-06 critic item 6 and
 * re-check item 1). A cursor either would change is dropped, not rewritten: a rewritten
 * cursor no longer pages, and hidden characters or a registered secret (token, buyer IP,
 * id key) in it are an attack. The cursor is paging state only: core never copies it into
 * UntrustedText or any other merchant-text field, and it is not text for the model.
 */
function isSafeCursor(cursor: string): boolean {
  return (
    CURSOR.test(cursor) &&
    sanitizeUntrusted(cursor, "cursor") === cursor &&
    scrubString(cursor) === cursor
  );
}

/**
 * Reads structuredContent.pagination: cursor, has_next_page and total_count. A cursor that
 * fails isSafeCursor is dropped, so the page reports no next page.
 */
export function parsePagination(
  content: JsonRecord,
): Pick<CatalogPage, "nextCursor" | "totalCountEstimate"> {
  const pagination = getRecord(content, "pagination");
  if (pagination === undefined) return {};
  const cursor = getString(pagination, "cursor");
  const hasNext = pagination["has_next_page"] === true;
  const total = pagination["total_count"];
  return {
    ...(hasNext && cursor !== undefined && isSafeCursor(cursor) ? { nextCursor: cursor } : {}),
    ...(typeof total === "number" && Number.isSafeInteger(total) && total >= 0
      ? { totalCountEstimate: total }
      : {}),
  };
}

/** Merges products from several lookup batches; the same product id keeps one entry. */
export function mergeProducts(products: readonly Product[]): Product[] {
  const byId = new Map<string, Product>();
  for (const product of products) {
    const seen = byId.get(product.id);
    if (seen === undefined) {
      byId.set(product.id, product);
      continue;
    }
    const known = new Set(seen.variants.map((variant) => variant.id));
    const extra = product.variants.filter((variant) => !known.has(variant.id));
    byId.set(product.id, { ...seen, variants: [...seen.variants, ...extra] });
  }
  return [...byId.values()];
}
