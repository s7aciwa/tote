/**
 * Product cards for `tote web` (T-19): what a page shows of one catalog offer. Built only
 * from fields core parsed and checked (titles and text as sanitized UntrustedText, URLs as
 * HttpsUrl). A surface must still set every string as text, never as markup.
 */
import type { Product, ShopDomain, Variant, VariantId } from "@tote/core";
import { displayText } from "./output.js";

/** Longest description a card carries, in characters. The page shows two lines. */
export const CARD_DESCRIPTION_MAX = 300;

/** Longest variant label a browse card carries, in characters. */
export const VARIANT_LABEL_MAX = 120;

/** Shopify's internal shop domains, never shown as a seller's domain. */
const INTERNAL_SUFFIX = ".myshopify.com";

/** The display fields of one offer that come from its product, not the variant. */
export interface CardProductInfo {
  /** Sanitized description, one line, at most CARD_DESCRIPTION_MAX characters. */
  readonly description: string | null;
  /** The first cdn.shopify.com image. */
  readonly image: { readonly url: string; readonly alt: string } | null;
  readonly rating: {
    readonly value: number;
    readonly scaleMax: number;
    readonly count: number | null;
  } | null;
}

/** The seller as a card shows it. */
export interface CardSeller {
  /** Sanitized seller name. */
  readonly name: string | null;
  /**
   * The seller's public domain: the host of seller.url, unless that host is a
   * myshopify.com domain. null when the catalog gives no public domain; the page then
   * shows "Shopify store" (lead addendum to T-19). Never resolved by a request.
   */
  readonly domain: string | null;
}

/** What a card shows of one offer beyond its title and price (ask mode, T-19). */
export interface OfferCardInfo extends CardProductInfo {
  readonly seller: CardSeller;
  readonly url: string | null;
}

/** The card fields of every offer of a product, keyed by variant id. */
export function offerCards(product: Product): [Variant["id"], OfferCardInfo][] {
  const info = cardProductInfo(product);
  return product.variants.map((variant) => [
    variant.id,
    { ...info, seller: cardSeller(variant), url: offerUrl(product, variant) },
  ]);
}

/** One offer of a browse card, for the page's variant select and cart (T-25). */
export interface CardVariant {
  readonly variantId: VariantId;
  /**
   * Sanitized variant title, else its options as "name: value", else "Option <n>". At most
   * VARIANT_LABEL_MAX characters.
   */
  readonly label: string;
  readonly price: { readonly amount: string; readonly currency: string };
  readonly available: boolean | "unknown";
  readonly seller: CardSeller;
  /**
   * The shop whose cart endpoint sells this offer (Variant.shop). The page groups its cart
   * by it and sends it back with api/cart, which checks it against what api/browse
   * returned. null when the catalog names no shop: such an offer cannot go in a cart.
   */
  readonly shop: ShopDomain | null;
}

/** One offer card. */
export interface CardView extends CardProductInfo {
  readonly title: string;
  readonly productId: string;
  readonly variantId: string | null;
  readonly price: { readonly amount: string; readonly currency: string } | null;
  readonly available: boolean | "unknown";
  readonly seller: CardSeller;
  /** The offer's product page: the variant url, else the product url. https only. */
  readonly url: string | null;
  /** How many offers the catalog grouped under this product. */
  readonly offerCount: number;
  /** Every offer of the product, first one first (browse mode, T-25). */
  readonly variants: readonly CardVariant[];
}

/** The public domain of a variant's seller, or null. */
export function publicDomain(variant: Variant | undefined): string | null {
  const url = variant?.seller?.url;
  if (url === undefined) return null;
  const host = new URL(url).hostname;
  return host.endsWith(INTERNAL_SUFFIX) ? null : host;
}

/** The seller of a variant as a card shows it. */
export function cardSeller(variant: Variant | undefined): CardSeller {
  const name = variant?.seller?.name;
  return {
    name: name === undefined ? null : displayText(name),
    domain: publicDomain(variant),
  };
}

function clipText(text: string, max: number): string {
  const chars = [...text.trim()];
  return chars.length <= max
    ? chars.join("")
    : `${chars
        .slice(0, max - 3)
        .join("")
        .trimEnd()}...`;
}

/** The product-level display fields of a card. */
export function cardProductInfo(product: Product): CardProductInfo {
  const image = product.images?.[0];
  const rating = product.rating;
  return {
    description:
      product.description === undefined
        ? null
        : clipText(displayText(product.description), CARD_DESCRIPTION_MAX),
    image:
      image === undefined
        ? null
        : {
            url: image.url,
            alt: image.altText === undefined ? "" : displayText(image.altText),
          },
    rating:
      rating === undefined
        ? null
        : { value: rating.value, scaleMax: rating.scaleMax, count: rating.count ?? null },
  };
}

/** The product page of an offer: the variant url, else the product url, else null. */
export function offerUrl(product: Product, variant: Variant | undefined): string | null {
  return variant?.url ?? product.url ?? null;
}

/** The label of a variant in the page's variant select. */
function variantLabel(variant: Variant, index: number): string {
  const title = displayText(variant.title).trim();
  const options = variant.options
    .map((option) => `${displayText(option.name)}: ${displayText(option.value)}`)
    .join(", ");
  const label = title !== "" ? title : options;
  return label !== "" ? clipText(label, VARIANT_LABEL_MAX) : `Option ${String(index + 1)}`;
}

/** The offers of a product as a browse card lists them. */
export function cardVariants(product: Product): CardVariant[] {
  return product.variants.map((variant, index) => ({
    variantId: variant.id,
    label: variantLabel(variant, index),
    price: { amount: variant.price.amount, currency: variant.price.currency },
    available: variant.available,
    seller: cardSeller(variant),
    shop: variant.shop ?? null,
  }));
}

/**
 * One card per product for browse mode, from the product's first offer, which is the one
 * Shopify lists first. A product without offers still gets a card, without price or seller.
 */
export function productCard(product: Product): CardView {
  const variant = product.variants[0];
  return {
    title: displayText(product.title),
    productId: product.id,
    variantId: variant?.id ?? null,
    price:
      variant === undefined
        ? null
        : { amount: variant.price.amount, currency: variant.price.currency },
    available: variant?.available ?? "unknown",
    seller: cardSeller(variant),
    url: offerUrl(product, variant),
    offerCount: product.variants.length,
    variants: cardVariants(product),
    ...cardProductInfo(product),
  };
}
