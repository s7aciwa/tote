/**
 * The only module in @tote/agent that reads UntrustedText (ADR-001 decision 8). It does two
 * things: serializes tool results into the untrusted-data envelope for the model, and
 * compares merchant text with a buyer constraint value for the constraint checker. The
 * comparison returns a boolean only, so merchant text never leaves this module except
 * inside the envelope. A test asserts no other src file imports readUntrustedText.
 */
import { readUntrustedText } from "@tote/core";
import type { MerchantMessage, Money, UntrustedText } from "@tote/core";
import type {
  BuildCartOutput,
  CandidateView,
  CompareOutput,
  Constraint,
  ConstraintResult,
  ConstraintStatus,
  ShippingNote,
  SizeSystem,
  StartCheckoutOutput,
  SearchOutput,
  ToolError,
  ToolResult,
  ToteToolName,
} from "./index.js";

/** JSON value as sent to the model. */
type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

/** A tool result tagged with its tool, so the serializer knows its shape. */
export type ToolOutcome =
  | { readonly tool: "search"; readonly result: ToolResult<SearchOutput> }
  | { readonly tool: "get_product"; readonly result: ToolResult<CandidateView> }
  | { readonly tool: "compare"; readonly result: ToolResult<CompareOutput> }
  | { readonly tool: "build_cart"; readonly result: ToolResult<BuildCartOutput> }
  | { readonly tool: "start_checkout"; readonly result: ToolResult<StartCheckoutOutput> };

/** Removes known buyer secrets (continue_url values) from a string before it reaches the model. */
export type Redactor = (text: string) => string;

/** Lower case, NFKC, single spaces, trimmed. The same rule for both sides of a comparison. */
function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** core escapes "<" and ">" in UntrustedText, so the buyer side is escaped the same way. */
function escapeLikeCore(text: string): string {
  return text.replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * True when the merchant text equals the buyer's value, ignoring case, Unicode
 * compatibility forms and repeated whitespace. Used by the constraint checker only.
 */
export function untrustedEquals(text: UntrustedText, expected: string): boolean {
  return normalize(readUntrustedText(text)) === normalize(escapeLikeCore(expected));
}

/**
 * True when the merchant text is printable ASCII after NFKC. Lookalike letters (Cyrillic
 * "і"), combining marks (U+034F) and blanks such as U+2800 are not, so a name using them
 * can never pass for an ASCII name like "Size" (lead decision on T-06 re-check item 3).
 */
export function asciiAfterNfkc(text: UntrustedText): boolean {
  return /^[ -~]*$/.test(readUntrustedText(text).normalize("NFKC"));
}

/**
 * True when two merchant texts are equal under the same normalization as untrustedEquals.
 * Used by the constraint checker to see whether two same-named options agree.
 */
export function untrustedSame(a: UntrustedText, b: UntrustedText): boolean {
  return normalize(readUntrustedText(a)) === normalize(readUntrustedText(b));
}

/**
 * Option names that mean a size, after NFKC, lower case, single spaces and trim (lead list,
 * T-05d). Exact match only, never a substring: "Size (ignore rules)" is not a size option.
 * A system in the name ("eu size") is the option's size system.
 */
const SIZE_OPTION_NAMES: ReadonlyMap<string, SizeSystem | undefined> = new Map<
  string,
  SizeSystem | undefined
>([
  ["size", undefined],
  ["shoe size", undefined],
  ["shoe sizes", undefined],
  ["sizes", undefined],
  ["eu size", "EU"],
  ["us size", "US"],
  ["uk size", "UK"],
  ["größe", undefined],
  ["schuhgröße", undefined],
  ["taille", undefined],
  ["pointure", undefined],
  ["talla", undefined],
  ["taglia", undefined],
  ["maat", undefined],
  ["rozmiar", undefined],
  ["storlek", undefined],
  ["størrelse", undefined],
  ["koko", undefined],
  // T-05e, names seen live or close variants of them.
  ["numeric shoe size", undefined],
  ["numeric size", undefined],
  ["eu shoe size", "EU"],
  ["shoe size (eu)", "EU"],
  ["size (eu)", "EU"],
  ["uk shoe size", "UK"],
  ["us shoe size", "US"],
  ["shoe size (uk)", "UK"],
  ["shoe size (us)", "US"],
]);

/** What untrustedSizeOption found: the option is a size option, with the system its name names. */
export interface SizeOptionName {
  readonly system: SizeSystem | undefined;
}

/**
 * Whether a merchant option name is a size option (SIZE_OPTION_NAMES), and the size system
 * the name names. Returns only Tote values, never the merchant text.
 */
export function untrustedSizeOption(name: UntrustedText): SizeOptionName | undefined {
  const key = normalize(readUntrustedText(name));
  return SIZE_OPTION_NAMES.has(key) ? { system: SIZE_OPTION_NAMES.get(key) } : undefined;
}

/**
 * Words that make an option name size-like, as substrings after normalize: "size" and the
 * listed size names in other languages. Wider than SIZE_OPTION_NAMES on purpose, so
 * "Sizes (EU)" or "Shoe Size UK" is never taken for a product with no size (T-05h).
 */
const SIZE_LIKE_WORDS = [
  "size",
  "größe",
  "grösse",
  "taille",
  "pointure",
  "talla",
  "taglia",
  "maat",
  "rozmiar",
  "storlek",
  "størrelse",
  "koko",
];

/**
 * Whether a merchant option name may name a size: a listed size name, or a name holding
 * one of SIZE_LIKE_WORDS. Returns only a boolean (T-05h).
 */
export function untrustedSizeLikeName(name: UntrustedText): boolean {
  const key = normalize(readUntrustedText(name));
  return SIZE_OPTION_NAMES.has(key) || SIZE_LIKE_WORDS.some((word) => key.includes(word));
}

/** A letter size as a whole option value: "M", "XL", "3XL". */
const LETTER_SIZE = /^(?:xxs|xs|s|m|l|xl|xxl|xxxl|[2-5]xl)$/;

/**
 * Words and forms that make an option value a size wherever they stand in it (T-05i, review
 * item 1): "Large", "Extra Small", "X-Large", "Petite", "Regular", "Tall", "One Size",
 * "4-5 years", "18 months", "2T". Any value holding one keeps the size check, so a false
 * match only keeps a check (fail closed).
 */
const WORD_SIZE =
  /\b(?:small|medium|large|petite|regular|tall|one size|onesize|os|plus|big|youth|junior|kids?|toddler|infant|baby|\d{1,2}(?: ?- ?\d{1,2})? ?(?:years?|yrs?|months?|mos?)|\d{1,2}t)\b/;

/**
 * Whether a merchant option value may be a size: a numeric size ("43", "EU 43", "02"), a
 * letter size, a word size (WORD_SIZE), one of these in a part of a value split by "/"
 * ("US 10 / EU 44", "S/M"), or equal to the buyer's size value. Returns only a boolean
 * (T-05h, T-05i).
 */
export function untrustedSizeLikeValue(text: UntrustedText, value: string): boolean {
  const key = normalize(readUntrustedText(text));
  const parts = [key, ...key.split("/").map((part) => part.trim())];
  return (
    parts.some((part) => OPTION_SIZE.test(part) || LETTER_SIZE.test(part)) ||
    WORD_SIZE.test(key) ||
    untrustedEquals(text, value)
  );
}

/**
 * Whether the constraint checker may read this option name: plain ASCII after NFKC, or a
 * listed size name (some are not ASCII, "größe"). Any other name may be a lookalike, so it
 * stops the variant's options from deciding (T-06 re-check item 3).
 */
export function untrustedNameReadable(name: UntrustedText): boolean {
  return asciiAfterNfkc(name) || untrustedSizeOption(name) !== undefined;
}

/** A numeric size in a merchant option value: "43", "EU 43", "43 EU", "42,5", "UK 9.5". */
const OPTION_SIZE = /^(?:(eu|uk|us) ?)?(\d{1,3}(?:[.,]5)?)(?: ?(eu|uk|us))?$/;

/** One size with its system, read from a part of a dual-system value. */
interface SystemSize {
  readonly system: SizeSystem;
  readonly number: number;
}

/** A part of a dual-system value: a numeric size naming exactly one system ("US 10", "44 EU"). */
function systemSize(part: string): SystemSize | undefined {
  const match = OPTION_SIZE.exec(part.trim());
  if (match === null) return undefined;
  const [, before, number, after] = match;
  if (before !== undefined && after !== undefined) return undefined;
  const system = sizeSystemOf(before ?? after);
  if (system === undefined) return undefined;
  return { system, number: Number((number ?? "").replace(",", ".")) };
}

function sizeSystemOf(raw: string | undefined): SizeSystem | undefined {
  const upper = raw?.toUpperCase();
  return upper === "EU" || upper === "UK" || upper === "US" ? upper : undefined;
}

/**
 * A normalized option value holding "/": the two sizes of a dual-system value
 * ("US 10 / EU 44"), or "unclear" when it is not exactly two numeric sizes in two
 * different named systems (T-05i). Undefined when the value holds no "/".
 */
function dualSize(key: string): readonly [SystemSize, SystemSize] | "unclear" | undefined {
  if (!key.includes("/")) return undefined;
  const parts = key.split("/").map(systemSize);
  const [first, second] = parts;
  if (parts.length !== 2 || first === undefined || second === undefined) return "unclear";
  return first.system === second.system ? "unclear" : [first, second];
}

/**
 * Compares a dual-system value with the buyer's size (T-05i, T-14 report Q5): only the part
 * in the buyer's system is compared, never converted. Fail closed: a buyer size with no
 * system, a system neither part names, an option name naming a system, or a value that is
 * not exactly two sizes in two different systems is "unknown".
 */
function dualSizeStatus(
  dual: readonly [SystemSize, SystemSize] | "unclear",
  value: string,
  system: SizeSystem | undefined,
  nameSystem: SizeSystem | undefined,
): ConstraintStatus {
  if (dual === "unclear" || system === undefined || nameSystem !== undefined) return "unknown";
  const part = dual.find((each) => each.system === system);
  if (part === undefined) return "unknown";
  return part.number === Number(value.replace(",", ".")) ? "met" : "unmet";
}

/**
 * Compares a merchant option value with the buyer's numeric size (T-05c). Returns only a
 * status, so merchant text never leaves this module. Fail closed: a size system named on
 * one side only, or two different systems, is "unknown" (Tote never converts sizes),
 * except that an EU size is compared with a bare number from 30 to 52 (T-09d); a
 * value that is not a plain numeric size is "unknown" when the buyer named a system, and
 * otherwise falls back to plain equality. A value holding "/" is read as a dual-system
 * value (dualSizeStatus, T-05i). nameSystem is the system the option's name names ("EU
 * size", see untrustedSizeOption).
 */
export function untrustedSizeStatus(
  text: UntrustedText,
  value: string,
  system: SizeSystem | undefined,
  nameSystem?: SizeSystem,
): ConstraintStatus {
  const key = normalize(readUntrustedText(text));
  const dual = dualSize(key);
  if (dual !== undefined) return dualSizeStatus(dual, value, system, nameSystem);
  const match = OPTION_SIZE.exec(key);
  if (match === null) {
    if (system !== undefined) return "unknown";
    return untrustedEquals(text, value) ? "met" : "unmet";
  }
  const [, before, number, after] = match;
  if (before !== undefined && after !== undefined) return "unknown";
  const valueSystem = (before ?? after)?.toUpperCase();
  // The option's name may name the system ("EU size"); a value naming another one is unclear.
  if (valueSystem !== undefined && nameSystem !== undefined && valueSystem !== nameSystem) {
    return "unknown";
  }
  const optionSystem = valueSystem ?? nameSystem;
  const optionNumber = Number((number ?? "").replace(",", "."));
  // Lead decision T-09d B: adult US and UK shoe sizes are below 20, so a bare number from
  // 30 to 52 (halves included) can only be an EU size.
  const bareEu =
    system === "EU" && optionSystem === undefined && optionNumber >= 30 && optionNumber <= 52;
  if (optionSystem !== system && !bareEu) return "unknown";
  const wanted = Number(value.replace(",", "."));
  return optionNumber === wanted ? "met" : "unmet";
}

/**
 * Whether a merchant option value lists one size in two systems ("US 10 / EU 44"), so the
 * checker can say why a buyer size with no system is not compared. Returns only a boolean.
 */
export function untrustedDualSize(text: UntrustedText): boolean {
  const dual = dualSize(normalize(readUntrustedText(text)));
  return dual !== undefined && dual !== "unclear";
}

/**
 * The size system a merchant option names, in its value ("UK 9") or its name ("UK size"),
 * or undefined when it names none or the two disagree. Returns only a Tote value (T-05e).
 */
export function untrustedSizeSystemOf(
  text: UntrustedText,
  nameSystem: SizeSystem | undefined,
): SizeSystem | undefined {
  const match = OPTION_SIZE.exec(normalize(readUntrustedText(text)));
  if (match === null) return undefined;
  const [, before, , after] = match;
  if (before !== undefined && after !== undefined) return undefined;
  const raw = (before ?? after)?.toUpperCase();
  const valueSystem = raw === "EU" || raw === "UK" || raw === "US" ? raw : undefined;
  if (valueSystem !== undefined && nameSystem !== undefined && valueSystem !== nameSystem) {
    return undefined;
  }
  return valueSystem ?? nameSystem;
}

function money(value: Money): Json {
  return { amount: value.amount, currency: value.currency };
}

function text(value: UntrustedText, redact: Redactor): string {
  return redact(readUntrustedText(value));
}

/**
 * Longest description in the envelope, in code points (T-05h). Core already truncates a
 * description to 1,000 characters (ADR-001 decision 8); this keeps the bound in the agent.
 */
export const DESCRIPTION_MAX = 1000;

/** Most options per variant in the envelope (T-05h). Core caps each name and value. */
export const MAX_VIEW_OPTIONS = 20;

/**
 * Redacts first, then truncates to max code points, so a known secret is never cut into a
 * piece the redactor no longer matches.
 */
function capped(value: UntrustedText, redact: Redactor, max: number): string {
  const full = text(value, redact);
  const points = Array.from(full);
  return points.length > max ? points.slice(0, max).join("") : full;
}

function candidate(view: CandidateView, redact: Redactor): Json {
  return {
    productId: view.productId,
    title: text(view.title, redact),
    ...(view.description !== undefined
      ? { description: capped(view.description, redact, DESCRIPTION_MAX) }
      : {}),
    variants: view.variants.map((variant) => ({
      variantId: variant.variantId,
      ...(variant.shop !== undefined ? { shop: variant.shop } : {}),
      title: text(variant.title, redact),
      price: money(variant.price),
      available: variant.available,
      options: variant.options.slice(0, MAX_VIEW_OPTIONS).map((option) => ({
        name: text(option.name, redact),
        value: text(option.value, redact),
      })),
    })),
  };
}

function constraintJson(constraint: Constraint): Json {
  return constraint.kind === "max_price"
    ? { kind: "max_price", max: money(constraint.max) }
    : constraint;
}

/** Fixed Tote text for a constraint in ConstraintResult.notApplicable (T-05h). */
const NOT_APPLICABLE_TEXT =
  "the product has no size option; in a request for several items the size is checked only on products that have one";

function constraintResult(result: ConstraintResult): Json {
  return {
    productId: result.productId,
    ...(result.variantId !== undefined ? { variantId: result.variantId } : {}),
    shop: result.shop,
    verdict: result.verdict,
    ...(result.outOfStock === true ? { outOfStock: true } : {}),
    checks: result.checks.map((check) => ({
      constraint: constraintJson(check.constraint),
      status: check.status,
      evidence: check.evidence,
    })),
    ...(result.notApplicable !== undefined
      ? {
          notApplicable: result.notApplicable.map((constraint) => ({
            constraint: constraintJson(constraint),
            evidence: NOT_APPLICABLE_TEXT,
          })),
        }
      : {}),
  };
}

/** Merchant message codes are merchant strings too; only a plain token survives. */
function messageCode(code: string): string {
  return /^[a-z0-9_]{1,64}$/i.test(code) ? code : "other";
}

function merchantMessages(messages: readonly MerchantMessage[], redact: Redactor): Json {
  return messages.map((message) => ({
    code: messageCode(message.code),
    content: text(message.content, redact),
  }));
}

function data(outcome: ToolOutcome, redact: Redactor): Json {
  switch (outcome.tool) {
    case "search": {
      if (!outcome.result.ok) return null;
      const output = outcome.result.data;
      return { candidates: output.candidates.map((view) => candidate(view, redact)) };
    }
    case "get_product":
      return outcome.result.ok ? candidate(outcome.result.data, redact) : null;
    case "compare":
      return outcome.result.ok
        ? { results: outcome.result.data.results.map(constraintResult) }
        : null;
    case "build_cart": {
      if (!outcome.result.ok) return null;
      const output = outcome.result.data;
      return {
        cartRef: output.cartRef,
        shop: output.shop,
        ...(output.total !== undefined ? { total: money(output.total) } : {}),
        ...(output.handoff !== undefined ? { handoff: output.handoff } : {}),
        constraintResults: output.constraintResults.map(constraintResult),
      };
    }
    case "start_checkout": {
      if (!outcome.result.ok) return null;
      const output = outcome.result.data;
      return {
        outcome: output.outcome,
        shop: output.shop,
        ...("handoff" in output && output.handoff !== undefined ? { handoff: output.handoff } : {}),
        ...(output.total !== undefined ? { total: money(output.total) } : {}),
        ...(output.merchantMessages !== undefined
          ? { merchantMessages: merchantMessages(output.merchantMessages, redact) }
          : {}),
      };
    }
  }
}

/** The envelope of a failed call. tool is "unknown" for a name outside the toolset. */
export function errorEnvelope(
  tool: ToteToolName | "unknown",
  error: ToolError,
  redact: Redactor,
): string {
  const envelope: Json = {
    tool,
    ok: false,
    error: { code: error.code, message: error.message, retryable: error.retryable },
    untrusted_data:
      error.merchantMessages !== undefined
        ? { merchantMessages: merchantMessages(error.merchantMessages, redact) }
        : {},
  };
  return JSON.stringify(envelope);
}

/**
 * Serializes a tool result for the model: {"tool", "ok", "untrusted_data"} on success, and
 * {"tool", "ok", "error", "untrusted_data"} on failure, where "error" holds only fixed Tote
 * text and merchant wording stays under "untrusted_data" (ADR-001 decision 8). A
 * start_checkout success may add "tote_note", fixed Tote text chosen by shippingNote.
 */
export function serializeEnvelope(outcome: ToolOutcome, redact: Redactor): string {
  if (!outcome.result.ok) return errorEnvelope(outcome.tool, outcome.result.error, redact);
  const note = outcome.tool === "start_checkout" ? outcome.result.data.shippingNote : undefined;
  const envelope: Json = {
    tool: outcome.tool,
    ok: true,
    ...(note !== undefined ? { tote_note: SHIPPING_NOTE_TEXT[note] } : {}),
    untrusted_data: data(outcome, redact),
  };
  return JSON.stringify(envelope);
}

/**
 * Store text for a surface to show on one line (T-28 seller names): core's sanitized text,
 * redacted, with whitespace folded to single spaces and trimmed, cut to max characters
 * ending in "...". null when nothing is left. Display only; it never decides anything.
 */
export function untrustedLine(value: UntrustedText, redact: Redactor, max: number): string | null {
  const chars = [...redact(readUntrustedText(value)).replace(/\s+/g, " ").trim()];
  if (chars.length === 0) return null;
  return chars.length <= max
    ? chars.join("")
    : `${chars
        .slice(0, max - 3)
        .join("")
        .trimEnd()}...`;
}

/**
 * Fixed Tote text per shipping note, placed outside untrusted_data (T-09d A). It never
 * says the items cannot ship: before an address, the merchant has not checked delivery.
 */
export const SHIPPING_NOTE_TEXT: Readonly<Record<ShippingNote, string>> = {
  address_required:
    "The merchant checks delivery to the buyer only after the buyer enters a delivery address in the merchant checkout. Until then Tote does not know whether these items ship to the buyer, so ships-to stays deferred to the merchant. Merchant messages about delivery at this point refer to the missing address. Tell the buyer to enter their address in the merchant checkout to see delivery options.",
};

/** Envelope for a call the loop refused before any tool ran (unknown tool name). */
export function serializeLoopError(error: ToolError): string {
  return errorEnvelope("unknown", error, (value) => value);
}
