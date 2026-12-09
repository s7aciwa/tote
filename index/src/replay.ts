/**
 * Mode B replay backend (methodology sections 3 and 8): a core FixtureTransport that
 * answers search_catalog with the deterministic catalog search (search.ts), get_product for
 * any product of the store's catalog, simulates create_cart and cancel_cart over the
 * synthetic catalog, and answers every other call (checkout tools included) as a miss. A
 * miss is a JSON-RPC error, which core turns into a non-retryable "tool_error"; the agent
 * counts the call against the run's tool budget like any other. A search that matches
 * nothing is not a miss: it answers with an empty product list.
 *
 * The backend keeps the store's view of every cart, so the runner can score the pre-cancel
 * cart and then cancel it. It never keeps continue_url: simulated carts carry the sanitized
 * value on the wire only.
 */
import { createFixtureTransport } from "@tote/core";
import type { FixtureTransport, UcpRequest, UcpResponse } from "@tote/core";
import { z } from "zod";
import type { Catalog } from "./catalog.js";
import type { ScoredLine } from "./predicate.js";
import { createCatalogSearch, parseSearchRequest } from "./search.js";
import type { SimLine, SimMessage } from "./wire.js";
import {
  holdsContinueUrl,
  WITHHELD_QUERY,
  cancelResult,
  cartResult,
  missBody,
  productResult,
  resultBody,
  searchResult,
} from "./wire.js";

/**
 * The query as raw results record it. A model query that matches the continue_url pattern
 * is replaced, so assertSafe cannot refuse the raw file of a paid run and lose its output
 * The search itself still runs on the real query.
 */
export function recordedQuery(query: string): string {
  return holdsContinueUrl(JSON.stringify(query)) ? WITHHELD_QUERY : query;
}

/** Agent profile URL of offline clients. Core requires one; nothing fetches it. */
export const OFFLINE_AGENT_PROFILE_URL = "https://example.invalid/agent-profile.json";

/** How the backend answered one call. */
export type ReplayOutcome = "hit" | "miss" | "simulated";

/** One search the backend answered: the query as sent, the page size and the result count. */
export interface ReplaySearch {
  readonly query: string;
  readonly limit: number;
  readonly results: number;
}

/**
 * One call the backend answered. Holds no response body. A search the backend answered
 * also carries what it asked for and how many products came back, so a run's raw results
 * show every query a model sent.
 */
export interface ReplayCall {
  readonly tool: string;
  readonly outcome: ReplayOutcome;
  readonly search?: ReplaySearch;
}

/** A cart as the simulated store holds it. */
export interface LiveCart {
  readonly cartId: string;
  readonly shop: string;
  readonly lines: readonly ScoredLine[];
}

/** The replay backend of one task run. */
export interface ReplayBackend {
  readonly transport: FixtureTransport;
  /** Every call so far, in order. */
  readonly calls: readonly ReplayCall[];
  /** Carts created and not cancelled, in creation order. */
  liveCarts(): readonly LiveCart[];
}

const createCartArgs = z.object({
  cart: z.object({
    line_items: z
      .array(
        z.object({
          item: z.object({ id: z.string() }),
          quantity: z.number().int().min(1).max(10),
        }),
      )
      .min(1),
  }),
});

const cancelCartArgs = z.object({ id: z.string() });

const getProductArgs = z.object({
  catalog: z.object({
    id: z.string(),
    selected: z.array(z.object({ name: z.string(), label: z.string() })).optional(),
  }),
});

/** The model-facing tool a UCP call serves, as the agent's tool log names it. */
export function modelToolOf(tool: string): string {
  switch (tool) {
    case "search_catalog":
      return "search";
    case "create_cart":
    case "update_cart":
      return "build_cart";
    default:
      return tool;
  }
}

/** Where a UCP request went: the shop hostname, or "global" for Global Catalog. */
export function shopOf(request: UcpRequest): string {
  return request.endpoint.kind === "shop" ? request.endpoint.shop : "global";
}

const OUT_OF_STOCK = "merchandise_out_of_stock";

function ok(body: unknown): UcpResponse {
  return { status: 200, headers: {}, body };
}

/** Creates the backend for one task run. State is per instance. */
export function createReplayBackend(catalog: Catalog): ReplayBackend {
  const calls: ReplayCall[] = [];
  const search = createCatalogSearch(catalog);
  const live = new Map<string, LiveCart>();
  let created = 0;

  const createCart = (request: UcpRequest): unknown => {
    const args = createCartArgs.safeParse(request.arguments);
    if (!args.success) return undefined;
    const shop = shopOf(request);
    const lines: SimLine[] = [];
    const messages: SimMessage[] = [];
    const currencies = new Set<string>();
    for (const item of args.data.cart.line_items) {
      const record = catalog.variant(item.item.id);
      // A variant of another store or outside the catalog is a miss, not a cart.
      if (record === undefined || record.shop !== shop) return undefined;
      currencies.add(record.price.currency);
      // A cart is one currency. Mixed lines are a miss, not a converted cart.
      if (currencies.size > 1) return undefined;
      if (record.stock < item.quantity) {
        // Live create_cart leaves an out-of-stock item out and says so with this code
        // (lead trace 2026-11-20, packages/agent/test/fixtures/create_cart).
        messages.push({
          type: "error",
          code: OUT_OF_STOCK,
          content: `${record.product_title} is out of stock.`,
        });
        continue;
      }
      lines.push({ record, quantity: item.quantity });
    }
    const currency = currencies.values().next().value;
    if (currency === undefined) return undefined;
    created += 1;
    const cartId = `gid://shopify/Cart/replay_${created}`;
    live.set(cartId, {
      cartId,
      shop,
      lines: lines.map((line) => ({
        variantId: line.record.variant_id,
        quantity: line.quantity,
      })),
    });
    return cartResult(cartId, lines, messages, currency);
  };

  const cancelCart = (request: UcpRequest): unknown => {
    const args = cancelCartArgs.safeParse(request.arguments);
    if (!args.success) return undefined;
    const cart = live.get(args.data.id);
    if (cart === undefined || cart.shop !== shopOf(request)) return undefined;
    live.delete(args.data.id);
    return cancelResult(args.data.id);
  };

  /** A search_catalog call on a store endpoint; Global Catalog is outside v0 (a miss). */
  const searchCatalog = (
    request: UcpRequest,
  ): { readonly call: ReplayCall; readonly body: unknown } | undefined => {
    const parsed = parseSearchRequest(request.arguments);
    if (parsed === undefined || request.endpoint.kind !== "shop") return undefined;
    const products = search(request.endpoint.shop, parsed);
    return {
      call: {
        tool: "search",
        outcome: "hit",
        search: {
          query: recordedQuery(parsed.query),
          limit: parsed.limit,
          results: products.length,
        },
      },
      body: searchResult(products),
    };
  };

  /**
   * get_product of any product of this store. With selections, only the variants that
   * carry every selected option label are listed (none when no variant does).
   */
  const getProduct = (request: UcpRequest): unknown => {
    const args = getProductArgs.safeParse(request.arguments);
    if (!args.success) return undefined;
    const product = catalog.product(args.data.catalog.id);
    if (product === undefined || product.shop !== shopOf(request)) return undefined;
    const selected = args.data.catalog.selected ?? [];
    return productResult(product, selected.length > 0 ? selected : undefined);
  };

  const transport = createFixtureTransport((request) => {
    const tool = modelToolOf(request.tool);
    if (request.tool === "search_catalog") {
      const answered = searchCatalog(request);
      calls.push(answered?.call ?? { tool, outcome: "miss" });
      return ok(answered === undefined ? missBody() : resultBody(answered.body));
    }
    const served =
      request.tool === "get_product"
        ? getProduct(request)
        : request.tool === "create_cart"
          ? createCart(request)
          : request.tool === "cancel_cart"
            ? cancelCart(request)
            : undefined;
    const outcome: ReplayOutcome =
      served === undefined ? "miss" : request.tool === "get_product" ? "hit" : "simulated";
    calls.push({ tool, outcome });
    return ok(served === undefined ? missBody() : resultBody(served));
  });

  return {
    transport,
    calls,
    liveCarts: () => [...live.values()],
  };
}
