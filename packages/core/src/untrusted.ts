import { inspect } from "node:util";
import { UcpError } from "./errors.js";
import type { UntrustedText } from "./index.js";
import { dropHiddenCharacters } from "./hidden.js";
import { scrubString } from "./redacted.js";

/** Maximum length in characters per kind of merchant text (ADR-001 decision 8). */
export const UNTRUSTED_TEXT_LIMITS = {
  title: 200,
  option: 100,
  description: 1000,
  /** Image alt text (T-19). */
  alt: 300,
  /** Seller name (T-19). */
  seller: 100,
  message: 300,
  cursor: 512,
} as const;

/** Kind of merchant text, which sets its length limit. */
export type UntrustedTextKind = keyof typeof UNTRUSTED_TEXT_LIMITS;

/** "<" and ">" as entities, other characters as they are. */
function escapeChar(char: string): string {
  if (char === "<") return "&lt;";
  if (char === ">") return "&gt;";
  return char;
}

/**
 * Sanitizes merchant text without parsing HTML (ADR-001 decision 8): drops control,
 * format (zero-width, bidi, tag), variation-selector and private-use characters and the
 * Hangul fillers U+115F, U+1160, U+3164 and U+FFA0, turns U+2028 and U+2029 into "\n", trims, escapes "<" and ">", then truncates to the limit counted in
 * characters of the escaped text. Truncation keeps whole escapes only, so the result is
 * never longer than the limit and never ends in half an entity.
 */
export function sanitizeUntrusted(raw: string, kind: UntrustedTextKind): string {
  const limit = UNTRUSTED_TEXT_LIMITS[kind];
  let length = 0;
  let out = "";
  for (const char of dropHiddenCharacters(raw).trim()) {
    const escaped = escapeChar(char);
    const size = escaped === char ? 1 : escaped.length;
    if (length + size > limit) break;
    length += size;
    out += escaped;
  }
  return out.trimEnd();
}

const texts = new WeakMap<object, string>();
const PLACEHOLDER = "[untrusted text]";

/**
 * Opaque holder. toString, toJSON and util.inspect give a placeholder, so merchant text
 * that slips into a template string or a log line shows no content.
 */
class UntrustedTextValue {
  toString(): string {
    return PLACEHOLDER;
  }

  toJSON(): string {
    return PLACEHOLDER;
  }

  [inspect.custom](): string {
    return PLACEHOLDER;
  }
}

/**
 * Sanitizes merchant text and redacts registered secrets (T-06 critic item 1). Hidden
 * characters are dropped before scrubbing, so a zero-width character inside a secret cannot
 * hide it from the scrubber and be removed afterwards to join it back. The text is scrubbed
 * again after sanitizing, so nothing the sanitizer changes can rebuild a secret.
 */
export function sanitizeAndScrub(raw: string, kind: UntrustedTextKind): string {
  return scrubString(sanitizeUntrusted(scrubString(dropHiddenCharacters(raw)), kind));
}

/**
 * Mints UntrustedText from a merchant or Shopify string through sanitizeAndScrub. Only
 * core's parsers call this.
 */
export function makeUntrustedText(raw: string, kind: UntrustedTextKind): UntrustedText {
  const holder = Object.freeze(new UntrustedTextValue());
  texts.set(holder, sanitizeAndScrub(raw, kind));
  return holder as unknown as UntrustedText;
}

/**
 * Returns the sanitized text. Only the agent's untrusted-envelope serializer and surfaces
 * rendering product data to the human call this (ADR-001 decision 8).
 */
export function readUntrustedText(text: UntrustedText): string {
  const value = texts.get(text);
  if (value === undefined) {
    throw new UcpError("invalid_input", {
      message: "The value is not UntrustedText minted by core.",
      hint: "Pass text returned by a core parser.",
    });
  }
  return value;
}
