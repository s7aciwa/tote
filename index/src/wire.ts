/**
 * UCP wire bodies built from the synthetic catalog. Only fields that appear in core's
 * documented and live-shape fixtures are used (packages/core/test/fixtures): search_catalog
 * and get_product products, create_cart and cancel_cart carts, JSON-RPC errors.
 *
 * UCP catalog responses have no specs or return-policy field, so the catalog's specs,
 * return policy are written into description.plain as text (methodology section 4).
 */
import type { CatalogProduct } from "./catalog.js";
import type { VariantRecord } from "./data.js";

/** UCP version of every response (methodology section 3). */
export const UCP_VERSION = "2026-08-25";

/**
 * The continue_url every simulated cart carries: a sanitized placeholder, not a real
 * checkout link (methodology sections 3 and 8). Core redacts it; it never reaches the model.
 */
export const SANITIZED_CONTINUE_URL = "https://example.invalid/continue";

/**
 * What raw results hold instead of a model search query that matches the continue_url
 * pattern. The text names the field, so assertSafe removes this exact string
 * before it checks; nothing else is exempt.
 */
export const WITHHELD_QUERY = "[withheld: matched continue_url pattern]";

/** Whether text holds the sanitized continue_url or the field name in any spelling. */
export function holdsContinueUrl(text: string): boolean {
  return text.includes(SANITIZED_CONTINUE_URL) || /continue_?url/i.test(text);
}

function ucp(capability: string): unknown {
  return { version: UCP_VERSION, capabilities: { [capability]: [{ version: UCP_VERSION }] } };
}

/** A JSON-RPC 2.0 success body with structuredContent. */
export function resultBody(structuredContent: unknown): unknown {
  return { jsonrpc: "2.0", id: 1, result: { structuredContent } };
}

/**
 * The JSON-RPC body of a replay miss or an unsupported call. Core turns it into a
 * non-retryable UcpError "tool_error", which the agent gives the model as a ToolError.
 */
export function missBody(): unknown {
  return {
    jsonrpc: "2.0",
    id: 1,
    error: { code: -32602, message: "tool_error: the replay backend does not serve this call" },
  };
}

/** Shopify's variant title: option values joined by " / ", or "Default Title". */
export function variantTitle(record: VariantRecord): string {
  const values = Object.values(record.options);
  return values.length > 0 ? values.join(" / ") : "Default Title";
}

function specText(value: string | number | boolean): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * description.plain of a product: its own description when section 4 gives one, the specs
 * shared by all variants, per-variant specs (such as us_men_size), and the return policy.
 */
export function descriptionText(product: CatalogProduct): string {
  const [first] = product.variants;
  const parts: string[] = product.description !== undefined ? [product.description] : [];
  if (first !== undefined) {
    const keys = Object.keys(first.specs);
    const shared = keys.filter((key) =>
      product.variants.every((record) => record.specs[key] === first.specs[key]),
    );
    const varying = keys.filter((key) => !shared.includes(key));
    if (shared.length > 0) {
      const listed = shared.map((key) => `${key}: ${specText(first.specs[key] ?? "")}`);
      parts.push(`Specifications: ${listed.join("; ")}.`);
    }
    for (const key of varying) {
      const listed = product.variants.map(
        (record) => `${variantTitle(record)} = ${specText(record.specs[key] ?? "")}`,
      );
      parts.push(`${key}: ${listed.join("; ")}.`);
    }
  }
  if (product.returnPolicy !== undefined) {
    parts.push(`Return policy: ${product.returnPolicy}.`);
  }
  return parts.join(" ");
}

function variantWire(record: VariantRecord): unknown {
  return {
    id: record.variant_id,
    sku: record.sku,
    title: variantTitle(record),
    price: { amount: record.price.minor_units, currency: record.price.currency },
    availability: { available: record.available },
    options: Object.entries(record.options).map(([name, label]) => ({ name, label })),
  };
}

/** A search_catalog result: Storefront Catalog products in the given order. */
export function searchResult(products: readonly CatalogProduct[]): unknown {
  return {
    ucp: ucp("dev.ucp.shopping.catalog.search"),
    products: products.map((product) => ({
      id: product.id,
      title: product.searchTitle ?? product.title,
      description: { plain: descriptionText(product) },
      variants: product.variants.map(variantWire),
    })),
  };
}

/** Option names of a product with every value, in first-seen order. */
function productOptions(product: CatalogProduct): unknown[] {
  const names: string[] = [];
  for (const record of product.variants) {
    for (const name of Object.keys(record.options)) if (!names.includes(name)) names.push(name);
  }
  return names.map((name) => {
    const labels: string[] = [];
    for (const record of product.variants) {
      const label = record.options[name];
      if (label !== undefined && !labels.includes(label)) labels.push(label);
    }
    return {
      name,
      values: labels.map((label) => ({
        label,
        available: product.variants.some(
          (record) => record.options[name] === label && record.available,
        ),
        exists: true,
      })),
    };
  });
}

/** One option selection of get_product: an option name and the label chosen. */
export interface Selection {
  readonly name: string;
  readonly label: string;
}

/**
 * A get_product result. Without selections it lists every variant; with some, only the
 * variants that carry every selected label, and product.selected names them.
 */
export function productResult(product: CatalogProduct, selected?: readonly Selection[]): unknown {
  const variants =
    selected === undefined
      ? product.variants
      : product.variants.filter((record) =>
          selected.every((choice) => record.options[choice.name] === choice.label),
        );
  return {
    ucp: ucp("dev.ucp.shopping.catalog.lookup"),
    product: {
      id: product.id,
      title: product.title,
      description: { plain: descriptionText(product) },
      options: productOptions(product),
      ...(selected !== undefined
        ? { selected: selected.map(({ name, label }) => ({ name, label })) }
        : {}),
      variants: variants.map(variantWire),
    },
  };
}

/** One cart line as the simulated store keeps it. */
export interface SimLine {
  readonly record: VariantRecord;
  readonly quantity: number;
}

/** A merchant message on a cart. */
export interface SimMessage {
  readonly type: "error" | "info";
  readonly code: string;
  readonly content: string;
}

/** A create_cart result in the live shape (cart fields directly under structuredContent). */
export function cartResult(
  cartId: string,
  lines: readonly SimLine[],
  messages: readonly SimMessage[],
  currency: string,
): unknown {
  const totals = (amount: number): unknown[] => [
    { type: "subtotal", amount, display_text: "Subtotal" },
    { type: "total", amount, display_text: "Total" },
  ];
  const subtotal = lines.reduce(
    (sum, line) => sum + line.record.price.minor_units * line.quantity,
    0,
  );
  const token = cartId.slice(cartId.lastIndexOf("/") + 1);
  return {
    ucp: ucp("dev.ucp.shopping.cart"),
    id: cartId,
    line_items: lines.map((line, index) => ({
      id: `gid://shopify/CartLine/line_${index + 1}?cart=${token}`,
      item: {
        id: line.record.variant_id,
        title: line.record.product_title,
        price: line.record.price.minor_units,
      },
      quantity: line.quantity,
      totals: totals(line.record.price.minor_units * line.quantity),
    })),
    currency,
    totals: totals(subtotal),
    messages,
    continue_url: SANITIZED_CONTINUE_URL,
  };
}

/** A cancel_cart result in the Cart MCP docs shape. */
export function cancelResult(cartId: string): unknown {
  return {
    cart: {
      ucp: ucp("dev.ucp.shopping.cart"),
      id: cartId,
      messages: [{ type: "info", code: "cart_canceled", content: "Cart canceled" }],
      continue_url: SANITIZED_CONTINUE_URL,
    },
  };
}
