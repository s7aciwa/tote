import { readUntrustedText, type CatalogPage, type UntrustedText } from "@tote/core";

/** One offer: a product variant with its own price, seller and availability. */
export interface OfferRow {
  /** Product title from core's sanitizer, with line breaks and tabs folded into spaces. */
  readonly title: string;
  readonly price: { readonly amount: string; readonly currency: string };
  /** Seller shop domain, or null when Shopify names none. */
  readonly shop: string | null;
  readonly available: boolean | "unknown";
}

/**
 * One row per variant, because price, seller and availability belong to the variant in
 * the Global Catalog. Titles go through readUntrustedText (ADR-001 decision 8); nothing
 * else from the response is printed.
 */
export function offerRows(page: CatalogPage): OfferRow[] {
  return page.products.flatMap((product) => {
    const title = displayText(product.title);
    return product.variants.map((variant) => ({
      title,
      price: { amount: variant.price.amount, currency: variant.price.currency },
      shop: variant.shop ?? null,
      available: variant.available,
    }));
  });
}

/**
 * Product text for display to the human: core's sanitized text (ADR-001 decision 8), with
 * line breaks and tabs folded into single spaces.
 */
export function displayText(text: UntrustedText): string {
  return readUntrustedText(text).replace(/\s+/g, " ");
}

/** Longest title shown in the text table, in characters. Longer titles end in "...". */
export const TITLE_WIDTH = 60;

/** The text cut to TITLE_WIDTH characters, ending in "..." when cut. */
export function clip(text: string): string {
  const chars = [...text];
  return chars.length <= TITLE_WIDTH ? text : `${chars.slice(0, TITLE_WIDTH - 3).join("")}...`;
}

function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - [...text].length));
}

function availability(value: boolean | "unknown"): string {
  if (value === "unknown") return "unknown";
  return value ? "yes" : "no";
}

/** Cells as aligned columns, two spaces apart, header first, ending in a newline. */
export function formatColumns(
  header: readonly string[],
  cells: readonly (readonly string[])[],
): string {
  const widths = header.map((name, column) =>
    Math.max([...name].length, ...cells.map((line) => [...(line[column] ?? "")].length)),
  );
  const lines = [header, ...cells].map((line) =>
    line
      .map((cell, column) =>
        column === line.length - 1 ? cell : pad(cell, (widths[column] ?? 0) + 2),
      )
      .join(""),
  );
  return `${lines.join("\n")}\n`;
}

/** The rows as an aligned text table with a header line, ending in a newline. */
export function formatTable(rows: readonly OfferRow[]): string {
  const cells = rows.map((row) => [
    clip(row.title),
    `${row.price.amount} ${row.price.currency}`,
    row.shop ?? "(not stated)",
    availability(row.available),
  ]);
  return formatColumns(["TITLE", "PRICE", "SHOP", "AVAILABLE"], cells);
}

/** The rows as JSON, ending in a newline. */
export function formatJson(rows: readonly OfferRow[]): string {
  return `${JSON.stringify(rows, null, 2)}\n`;
}
