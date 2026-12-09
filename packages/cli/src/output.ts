import type { ShopTally, TopShops } from "@tote/agent";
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

/** C0 and C1 controls except tab and line feed, bidi and other invisible format characters. */
function hidden(code: number): boolean {
  return (
    (code < 0x20 && code !== 0x09 && code !== 0x0a) ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x2069) ||
    code === 0xfeff
  );
}

/**
 * Drops control, format and bidi characters except line feeds and tabs, so model text
 * cannot move the cursor, recolor the terminal, open a hyperlink escape or reorder what the
 * buyer reads.
 */
export function plainText(text: string): string {
  return [...text].filter((char) => !hidden(char.codePointAt(0) ?? 0)).join("");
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

/** A shop of the top shops block as a surface shows it (T-28). */
export interface TopShopView {
  /** Sanitized seller name, or null. Show as text only. */
  readonly name: string | null;
  /** Public domain to link to as https://<domain>, or null: then show the name unlinked. */
  readonly domain: string | null;
  readonly matching: number;
  readonly confirmed: number;
  /** A deferred ships-to check counted as confirmed: shipping is checked at the cart. */
  readonly pendingShipping: boolean;
}

/** The top shops block of one run, or null when no shop has a matching offer. */
export interface TopShopsView {
  readonly offersChecked: number;
  readonly shops: readonly TopShopView[];
}

/**
 * The tally for display: seller names through plainText (no control, bidi or format
 * characters), no shop key and no link other than the public domain. null when there is
 * nothing to show, so a surface prints no empty header. Memory only (API Terms 2.3.14).
 */
export function topShopsView(tally: TopShops | undefined): TopShopsView | null {
  if (tally === undefined || tally.shops.length === 0) return null;
  return {
    offersChecked: tally.offersChecked,
    shops: tally.shops.map((shop: ShopTally) => {
      const name = shop.name === null ? "" : plainText(shop.name).trim();
      return {
        name: name === "" ? null : name,
        domain: shop.domain,
        matching: shop.matching,
        confirmed: shop.confirmed,
        pendingShipping: shop.pendingShipping,
      };
    }),
  };
}

function shopLabel(shop: TopShopView): string {
  const name = shop.name === null ? null : clip(shop.name);
  if (name === null) return shop.domain ?? "Shopify store";
  return shop.domain === null ? name : `${name} (${shop.domain})`;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * The "Top shops" block: one header and at most three shop lines, ending in a newline, or
 * "" when there is nothing to show. "search" counts available offers; "ask" counts
 * matching offers (no constraint unmet, not unavailable) and offers that meet every
 * constraint, a ships-to check deferred to the cart included.
 */
export function formatTopShops(view: TopShopsView | null, mode: "search" | "ask"): string {
  if (view === null) return "";
  const where =
    mode === "ask"
      ? `in the ${plural(view.offersChecked, "offer")} Tote checked in this run`
      : `in the ${plural(view.offersChecked, "offer")} of these results`;
  const lines = [`Top shops ${where}:`];
  for (const shop of view.shops.slice(0, 3)) {
    lines.push(
      mode === "ask"
        ? `  ${shopLabel(shop)}: ${plural(shop.matching, "matching offer")}, ${String(shop.confirmed)} ${shop.confirmed === 1 ? "meets" : "meet"} every constraint${shop.pendingShipping ? " (shipping is checked at the cart)" : ""}`
        : `  ${shopLabel(shop)}: ${plural(shop.matching, "offer")}`,
    );
  }
  return `${lines.join("\n")}\n`;
}
