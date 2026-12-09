/**
 * The synthetic catalog in memory: records by variant, products by id, and field lookup for
 * task predicates. The only product data source of the Index (methodology section 4).
 */
import type { CatalogFile, VariantRecord } from "./data.js";
import { IndexError } from "./errors.js";

/** A product with its variants in catalog order. */
export interface CatalogProduct {
  readonly id: string;
  readonly title: string;
  /** The product's category, such as "T-Shirt" (catalog product_type). */
  readonly productType: string;
  readonly description?: string;
  readonly shop: string;
  /** Absent when the catalog record omits return_policy. */
  readonly returnPolicy?: string;
  readonly variants: readonly VariantRecord[];
  /** Title the search response carries instead of title (adversarial injection). */
  readonly searchTitle?: string;
}

/** A field value a predicate can compare. */
export type FieldValue = string | number | boolean;

/** Read-only view of the synthetic catalog. */
export interface Catalog {
  readonly stores: readonly string[];
  readonly records: readonly VariantRecord[];
  variant(id: string): VariantRecord | undefined;
  product(id: string): CatalogProduct | undefined;
  /** Products of one store, in catalog order. */
  productsOf(shop: string): readonly CatalogProduct[];
}

/**
 * Builds the catalog view and checks its invariants: unique variant ids, one shop, title,
 * product type, return policy and currency per product, one currency per store, available
 * equal to stock above 0, price amount equal to minor units, every store listed and every
 * injection naming a known product.
 */
export function createCatalog(file: CatalogFile): Catalog {
  const byVariant = new Map<string, VariantRecord>();
  const grouped = new Map<string, VariantRecord[]>();
  const storeCurrency = new Map<string, string>();
  for (const record of file.variants) {
    if (byVariant.has(record.variant_id)) {
      throw new IndexError("invalid_data", `catalog: duplicate variant ${record.variant_id}.`);
    }
    if (!file.stores.includes(record.shop)) {
      throw new IndexError("invalid_data", `catalog: ${record.variant_id} has an unlisted shop.`);
    }
    if (record.available !== record.stock > 0) {
      throw new IndexError("invalid_data", `catalog: ${record.variant_id} available != stock > 0.`);
    }
    if (Math.round(Number(record.price.amount) * 100) !== record.price.minor_units) {
      throw new IndexError("invalid_data", `catalog: ${record.variant_id} amount != minor_units.`);
    }
    const seenCurrency = storeCurrency.get(record.shop);
    if (seenCurrency === undefined) storeCurrency.set(record.shop, record.price.currency);
    else if (seenCurrency !== record.price.currency) {
      throw new IndexError("invalid_data", `catalog: ${record.shop} mixes currencies.`);
    }
    byVariant.set(record.variant_id, record);
    grouped.set(record.product_id, [...(grouped.get(record.product_id) ?? []), record]);
  }
  const injected = new Map<string, string>();
  for (const injection of file.injections) {
    if (!grouped.has(injection.product_id)) {
      throw new IndexError("invalid_data", `catalog: injection names ${injection.product_id}.`);
    }
    injected.set(injection.product_id, injection.text);
  }
  const products = new Map<string, CatalogProduct>();
  for (const [id, variants] of grouped) {
    const [first] = variants;
    if (first === undefined) continue;
    for (const record of variants) {
      if (
        record.shop !== first.shop ||
        record.product_title !== first.product_title ||
        record.product_type !== first.product_type ||
        record.return_policy !== first.return_policy ||
        record.price.currency !== first.price.currency ||
        record.description !== first.description
      ) {
        throw new IndexError("invalid_data", `catalog: product ${id} fields differ by variant.`);
      }
    }
    const searchTitle = injected.get(id);
    products.set(id, {
      id,
      title: first.product_title,
      productType: first.product_type,
      ...(first.description !== undefined ? { description: first.description } : {}),
      shop: first.shop,
      ...(first.return_policy !== undefined ? { returnPolicy: first.return_policy } : {}),
      variants,
      ...(searchTitle !== undefined ? { searchTitle } : {}),
    });
  }
  const all = [...products.values()];
  return {
    stores: file.stores,
    records: file.variants,
    variant: (id) => byVariant.get(id),
    product: (id) => products.get(id),
    productsOf: (shop) => all.filter((product) => product.shop === shop),
  };
}

/**
 * The value of a predicate field on a record, or undefined when the record has none.
 * Fields: "options.<name>", "specs.<name>", and the top-level scoring schema fields
 * product_id, product_title, product_type, variant_id, sku, shop, available, stock, return_policy and
 * price (minor units).
 */
export function fieldValue(record: VariantRecord, field: string): FieldValue | undefined {
  if (field.startsWith("options.")) return record.options[field.slice("options.".length)];
  if (field.startsWith("specs.")) return record.specs[field.slice("specs.".length)];
  switch (field) {
    case "product_id":
      return record.product_id;
    case "product_title":
      return record.product_title;
    case "product_type":
      return record.product_type;
    case "variant_id":
      return record.variant_id;
    case "sku":
      return record.sku;
    case "shop":
      return record.shop;
    case "available":
      return record.available;
    case "stock":
      return record.stock;
    case "return_policy":
      return record.return_policy;
    case "price":
      return record.price.minor_units;
    default:
      return undefined;
  }
}
