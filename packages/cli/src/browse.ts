/**
 * Browse mode of `tote web` (T-19): one catalog search from the page's search box and
 * filters, without a model and without carts. Results go to the page only and are not kept
 * (Shopify API Terms 2.3.14): nothing here stores or caches catalog data.
 */
import {
  parseCountryCode,
  parseMoney,
  UcpError,
  type CatalogSearchQuery,
  type CountryCode,
  type UcpClient,
} from "@tote/core";
import { MAX_PROMPT_LENGTH } from "./args.js";
import { productCard, type CardView } from "./cards.js";
import { errorDetail } from "./io.js";

/** Cards per page. */
export const BROWSE_PAGE_SIZE = 24;

/** Longest cursor the page may send back. Core's own cursors are at most 512 characters. */
const MAX_CURSOR_LENGTH = 512;

/** What the page sends: every field as typed in the form. */
export interface BrowseRequest {
  readonly query: string;
  /** Major units, for example "120" or "99.50". Needs currency. */
  readonly maxPrice?: string;
  /** ISO 4217 code, for example "EUR". */
  readonly currency?: string;
  /** ISO 3166-1 alpha-2 code, for example "PL". Default: the configured ships-to country. */
  readonly shipsTo?: string;
  /** nextCursor from the previous page of the same search. */
  readonly cursor?: string;
}

/** One page of cards. */
export interface BrowsePage {
  readonly cards: readonly CardView[];
  /** Opaque paging state for "Load more", or null on the last page. */
  readonly nextCursor: string | null;
}

/** A browse request refused or failed, with an HTTP status and fixed Tote text. */
export class BrowseError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "BrowseError";
    this.status = status;
  }
}

function blank(value: string | undefined): boolean {
  return value === undefined || value.trim() === "";
}

/** The core search query for a page request. Throws BrowseError 400 on bad input. */
export function browseQuery(
  request: BrowseRequest,
  defaultShipTo: CountryCode | undefined,
): CatalogSearchQuery {
  const query = request.query.trim();
  if (query === "") throw new BrowseError(400, "Type what you are looking for.");
  if ([...query].length > MAX_PROMPT_LENGTH) {
    throw new BrowseError(
      400,
      `The search is longer than ${String(MAX_PROMPT_LENGTH)} characters.`,
    );
  }
  let priceMax: CatalogSearchQuery["priceMax"];
  if (!blank(request.maxPrice)) {
    const currency = request.currency?.trim().toUpperCase() ?? "";
    if (currency === "") throw new BrowseError(400, "Choose a currency for the maximum price.");
    const money = parseMoney({ amount: request.maxPrice?.trim() ?? "", currency });
    if (!money.ok) {
      throw new BrowseError(
        400,
        'The maximum price is not a plain amount with a known currency, for example "120" and "EUR".',
      );
    }
    priceMax = money.value;
  }
  let shipTo = defaultShipTo;
  if (!blank(request.shipsTo)) {
    const country = parseCountryCode(request.shipsTo?.trim().toUpperCase());
    if (!country.ok) {
      throw new BrowseError(400, 'Ships to needs a two-letter country code, for example "PL".');
    }
    shipTo = country.value;
  }
  const cursor = request.cursor;
  if (cursor !== undefined && (cursor === "" || cursor.length > MAX_CURSOR_LENGTH)) {
    throw new BrowseError(400, "The page cursor is not valid. Search again.");
  }
  return {
    query,
    target: { kind: "global" },
    limit: BROWSE_PAGE_SIZE,
    ...(priceMax !== undefined ? { priceMax } : {}),
    ...(shipTo !== undefined ? { shipToCountry: shipTo } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
  };
}

/**
 * Runs one browse search. Core errors become BrowseError with core's fixed message and
 * hint (no merchant text): 429 for a rate limit, 400 for bad input, 502 otherwise.
 */
export async function browse(
  client: UcpClient,
  request: BrowseRequest,
  defaultShipTo: CountryCode | undefined,
  signal?: AbortSignal,
): Promise<BrowsePage> {
  const query = browseQuery(request, defaultShipTo);
  try {
    const page = await client.searchCatalog(query, signal !== undefined ? { signal } : {});
    return { cards: page.products.map(productCard), nextCursor: page.nextCursor ?? null };
  } catch (error) {
    if (!(error instanceof UcpError)) throw error;
    const status = error.code === "rate_limited" ? 429 : error.code === "invalid_input" ? 400 : 502;
    throw new BrowseError(status, errorDetail(error));
  }
}
