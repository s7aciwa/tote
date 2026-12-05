/**
 * Catalog fields for display (T-19): product images, product and offer links, seller name
 * and storefront URL, product rating and plain text from an html description. Every field
 * is untrusted: URLs must pass parseHttpsUrl and a host rule, text becomes UntrustedText.
 * Sources: product.media, product.url, variants[].url, variants[].seller and rating are on
 * https://shopify.dev/docs/agents/catalog/global-catalog-extension and in the UCP catalog
 * spec (https://ucp.dev/latest/specification/shopping/catalog/).
 */
import type {
  HttpsUrl,
  ProductImage,
  ProductRating,
  UntrustedText,
  VariantSeller,
} from "./index.js";
import { dropHiddenCharacters } from "./hidden.js";
import { getArray, getRecord, getString, isRecord, type JsonRecord } from "./json.js";
import { parseShopDomain, tryParse } from "./parsers.js";
import { scrubString } from "./redacted.js";
import { makeUntrustedText } from "./untrusted.js";

/** Longest URL core keeps, in characters. */
export const MAX_URL_LENGTH = 2048;
/** Most images kept per product. */
export const MAX_PRODUCT_IMAGES = 10;
/** The only host core keeps product images from. */
export const IMAGE_HOST = "cdn.shopify.com";
/** Largest rating scale core accepts. Shopify documents 5. */
const MAX_RATING_SCALE = 100;

/**
 * Parses an absolute https URL from a catalog response, or undefined when it is not one:
 * a scheme other than https, userinfo, a port, an IP address host, whitespace or hidden
 * characters, a registered secret, or more than MAX_URL_LENGTH characters. Returns the
 * WHATWG-normalized href.
 */
export function parseHttpsUrl(raw: unknown): HttpsUrl | undefined {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_URL_LENGTH) return undefined;
  if (/\s/.test(raw) || dropHiddenCharacters(raw) !== raw) return undefined;
  if (!raw.toLowerCase().startsWith("https://")) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
    return undefined;
  }
  if (tryParse(parseShopDomain, url.hostname) === undefined) return undefined;
  const href = url.href;
  // scrubString redacts every query string after "https://", so the secret check runs on
  // the URL without its scheme: it then looks only for registered secrets.
  const rest = href.slice("https://".length);
  if (href.length > MAX_URL_LENGTH || scrubString(rest) !== rest) return undefined;
  return href as HttpsUrl;
}

/** The hostname of a URL core parsed. */
export function urlHost(url: HttpsUrl): string {
  return new URL(url).hostname;
}

/** An https URL whose host is one of hosts, or undefined. */
export function parseLinkOnHosts(raw: unknown, hosts: ReadonlySet<string>): HttpsUrl | undefined {
  const url = parseHttpsUrl(raw);
  return url !== undefined && hosts.has(urlHost(url)) ? url : undefined;
}

/**
 * product.media[] items with type "image" and an https url on cdn.shopify.com, with their
 * alt_text. Other types, hosts and malformed items are dropped. At most MAX_PRODUCT_IMAGES.
 */
export function parseImages(product: JsonRecord): ProductImage[] | undefined {
  const media = getArray(product, "media");
  if (media === undefined) return undefined;
  const images: ProductImage[] = [];
  for (const item of media) {
    if (images.length >= MAX_PRODUCT_IMAGES) break;
    if (!isRecord(item) || item["type"] !== "image") continue;
    const url = parseHttpsUrl(item["url"]);
    if (url === undefined || urlHost(url) !== IMAGE_HOST) continue;
    const alt = getString(item, "alt_text");
    const altText = alt === undefined ? undefined : makeUntrustedText(alt, "alt");
    images.push({ url, ...(altText !== undefined ? { altText } : {}) });
  }
  return images.length > 0 ? images : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * product.rating { value, scale_max, scale_min?, count? }. Dropped when value or scale_max
 * is missing, the scale is not positive or above 100, or value lies outside the scale.
 * count is kept only as a non-negative safe integer.
 */
export function parseRating(product: JsonRecord): ProductRating | undefined {
  const rating = getRecord(product, "rating");
  if (rating === undefined) return undefined;
  const value = finiteNumber(rating["value"]);
  const scaleMax = finiteNumber(rating["scale_max"]);
  const scaleMin = finiteNumber(rating["scale_min"]) ?? 0;
  if (value === undefined || scaleMax === undefined) return undefined;
  if (scaleMax <= 0 || scaleMax > MAX_RATING_SCALE || value < scaleMin || value > scaleMax) {
    return undefined;
  }
  const count = rating["count"];
  return {
    value,
    scaleMax,
    ...(typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? { count } : {}),
  };
}

/** variants[].seller name and storefront url. undefined when neither is usable. */
export function parseSeller(variant: JsonRecord): VariantSeller | undefined {
  const seller = getRecord(variant, "seller");
  if (seller === undefined) return undefined;
  const rawName = getString(seller, "name");
  const name = rawName === undefined ? undefined : makeUntrustedText(rawName, "seller");
  const url = parseHttpsUrl(seller["url"]);
  if (name === undefined && url === undefined) return undefined;
  return { ...(name !== undefined ? { name } : {}), ...(url !== undefined ? { url } : {}) };
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntity(entity: string, name: string): string {
  if (name.startsWith("#")) {
    const hex = name[1] === "x" || name[1] === "X";
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : entity;
  }
  return ENTITIES[name.toLowerCase()] ?? entity;
}

/**
 * Plain text of an html description, without parsing it as a document: drops script and
 * style elements with their content, turns block ends and <br> into line breaks, drops every
 * other tag and comment and decodes common entities. The result is still untrusted text.
 */
export function htmlToText(html: string): string {
  // A tag is "<" or "</", a letter, a name and optional attributes up to ">", so text such
  // as "size 10 < size 11 > 9" is kept.
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)\s*>/gi, "\n")
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?\/?>/g, " ")
    .replace(/&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z]{2,8});/g, decodeEntity)
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{2,}/g, "\n");
}

/**
 * Plain text of a description field. Live Global Catalog descriptions (observed 2026-12-04)
 * hold markup in either field, sometimes entity-escaped ("&lt;p&gt;"), so both fields go
 * through htmlToText twice: once for markup, once for markup that was escaped.
 */
export function descriptionText(raw: string): string {
  return htmlToText(htmlToText(raw));
}

/** description.plain, else description.html, as plain text and UntrustedText. */
export function parseDescriptionText(product: JsonRecord): UntrustedText | undefined {
  const description = getRecord(product, "description");
  if (description === undefined) return undefined;
  const text = getString(description, "plain") ?? getString(description, "html");
  return text === undefined ? undefined : makeUntrustedText(descriptionText(text), "description");
}
