/**
 * Deterministic search over the synthetic catalog (methodology sections 3 and 8). The replay
 * backend answers every search_catalog call with it, so any phrasing a model sends gets an
 * answer, not only the reference script's exact query and limit.
 *
 * The rule:
 * - Text is lowercased (after Unicode NFKC) and split into tokens of letters and digits. A
 *   word joined by "-", "/" or "." also gives its joined form ("usb-c" gives usb, c, usbc).
 *   A token of more than 3 characters loses a plural ending: "ies" becomes "y"; "sses",
 *   "shes", "ches" and "xes" lose "es"; any other final "s" is dropped except after "s",
 *   "u" or "i". Query tokens on the stop list below are ignored.
 * - A product's searchable fields and weights: title 4, product type 3 (the catalog's
 *   product_type, one plain category per product; the v0 catalog has no vendor field),
 *   option values 2, description 1 (description.plain as the response carries it:
 *   description, specs, return policy).
 * - A query token scores the weight of the best field that holds it. A product's score is
 *   the sum over the query's distinct tokens. Products scoring 0 are not returned.
 * - Order: score, high first, then product id ascending (code unit order).
 * - Filters: filters.price.min and max (minor units, inclusive) keep a product when any
 *   variant is priced in range. When context.currency is set, only variants priced in that
 *   currency count, and a product with none is left out. Prices are never converted. When
 *   currency is omitted, every variant counts, which is how v0 searches behave.
 * - pagination.limit (1 to 50) cuts the ordered list. A request with a cursor returns no
 *   products: this backend never sends a cursor, so none can be valid.
 */
import { z } from "zod";
import type { Catalog, CatalogProduct } from "./catalog.js";
import { descriptionText } from "./wire.js";

/** Words that say nothing about a product. */
const STOP_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "any",
  "for",
  "from",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

/** Field weights of the ranking. */
export const FIELD_WEIGHTS = { title: 4, productType: 3, options: 2, description: 1 } as const;

/** One token without its plural ending. */
function stem(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (/(?:sses|shes|ches|xes)$/.test(token)) return token.slice(0, -2);
  if (token.endsWith("s") && !/[sui]s$/.test(token)) return token.slice(0, -1);
  return token;
}

/** The search tokens of a text, in order, with repeats. */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  for (const word of text.normalize("NFKC").toLowerCase().split(/\s+/)) {
    const parts = word.split(/[^\p{L}\p{N}]+/u).filter((part) => part.length > 0);
    tokens.push(...parts);
    if (parts.length > 1 && /^[\p{L}\p{N}]+(?:[-/.][\p{L}\p{N}]+)+$/u.test(word)) {
      tokens.push(parts.join(""));
    }
  }
  return tokens.map(stem);
}

/** What a search asks for, read from the search_catalog catalog object. */
export interface SearchRequest {
  readonly query: string;
  readonly limit: number;
  readonly priceMin?: number;
  readonly priceMax?: number;
  readonly currency?: string;
  readonly cursor?: string;
}

const minorUnits = z.number().int().nonnegative();

/** The parts of core's search_catalog arguments the backend reads (core catalog.ts). */
const searchArgs = z.object({
  catalog: z.object({
    query: z.string().min(1),
    filters: z
      .object({
        price: z.object({ min: minorUnits.optional(), max: minorUnits.optional() }).optional(),
      })
      .optional(),
    context: z.object({ currency: z.string().optional() }).optional(),
    pagination: z
      .object({
        limit: z.number().int().min(1).max(50).optional(),
        cursor: z.string().min(1).optional(),
      })
      .optional(),
  }),
});

/** Default page size when the request names none (core sends 10 by default). */
const DEFAULT_LIMIT = 10;

/** Reads a search request, or undefined when the arguments are not a valid search. */
export function parseSearchRequest(args: unknown): SearchRequest | undefined {
  const parsed = searchArgs.safeParse(args);
  if (!parsed.success) return undefined;
  const { query, filters, context, pagination } = parsed.data.catalog;
  const price = filters?.price;
  return {
    query,
    limit: pagination?.limit ?? DEFAULT_LIMIT,
    ...(price?.min !== undefined ? { priceMin: price.min } : {}),
    ...(price?.max !== undefined ? { priceMax: price.max } : {}),
    ...(context?.currency !== undefined ? { currency: context.currency } : {}),
    ...(pagination?.cursor !== undefined ? { cursor: pagination.cursor } : {}),
  };
}

/** A product's token sets by field. */
interface Indexed {
  readonly product: CatalogProduct;
  readonly fields: readonly (readonly [number, ReadonlySet<string>])[];
}

function indexProduct(product: CatalogProduct): Indexed {
  const options = product.variants.flatMap((record) => Object.values(record.options));
  return {
    product,
    fields: [
      [FIELD_WEIGHTS.title, new Set(tokenize(product.title))],
      [FIELD_WEIGHTS.productType, new Set(tokenize(product.productType))],
      [FIELD_WEIGHTS.options, new Set(tokenize(options.join(" ")))],
      [FIELD_WEIGHTS.description, new Set(tokenize(descriptionText(product)))],
    ],
  };
}

/** The score of one product for the query tokens. */
function score(indexed: Indexed, tokens: ReadonlySet<string>): number {
  let total = 0;
  for (const token of tokens) {
    let best = 0;
    for (const [weight, set] of indexed.fields) if (set.has(token) && weight > best) best = weight;
    total += best;
  }
  return total;
}

function inPriceRange(product: CatalogProduct, request: SearchRequest): boolean {
  return product.variants.some((record) => {
    if (request.currency !== undefined && record.price.currency !== request.currency) return false;
    if (request.priceMin !== undefined && record.price.minor_units < request.priceMin) return false;
    if (request.priceMax !== undefined && record.price.minor_units > request.priceMax) return false;
    return true;
  });
}

/** A search over one store's products, by the rule in this file's header. */
export function createCatalogSearch(
  catalog: Catalog,
): (shop: string, request: SearchRequest) => CatalogProduct[] {
  const byShop = new Map<string, Indexed[]>();
  for (const shop of catalog.stores) byShop.set(shop, catalog.productsOf(shop).map(indexProduct));
  return (shop, request) => {
    if (request.cursor !== undefined) return [];
    const tokens = new Set(tokenize(request.query).filter((token) => !STOP_WORDS.has(token)));
    return (byShop.get(shop) ?? [])
      .filter((indexed) => inPriceRange(indexed.product, request))
      .map((indexed) => ({ product: indexed.product, score: score(indexed, tokens) }))
      .filter((entry) => entry.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          (a.product.id < b.product.id ? -1 : a.product.id > b.product.id ? 1 : 0),
      )
      .slice(0, request.limit)
      .map((entry) => entry.product);
  };
}
