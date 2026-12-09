/**
 * Deterministic constraint extraction and checking (ADR-001 decision 6). The model never
 * judges a constraint. Evidence strings are written by Tote from structured fields and the
 * buyer's own constraint values; they never copy product text.
 */
import { parseMoney } from "@tote/core";
import type { Money, Product, ShopDomain, Variant } from "@tote/core";
import type {
  Constraint,
  ConstraintCheck,
  ConstraintExtraction,
  ConstraintResult,
  ConstraintSource,
  ExtractionNote,
  ShoppingTask,
  SizeSystem,
  Verdict,
} from "./index.js";
import {
  untrustedEquals,
  untrustedNameReadable,
  untrustedSame,
  untrustedDualSize,
  untrustedSizeLikeName,
  untrustedSizeLikeValue,
  untrustedSizeOption,
  untrustedSizeStatus,
  untrustedSizeSystemOf,
} from "./untrusted.js";

/** Words that introduce a price ceiling. Matched right before an amount. */
const CEILING_WORDS =
  /\b(?:under|below|less than|cheaper than|max(?:imum)?|up to|at most|no more than|budget(?: of| is)?)\s+$/i;

/**
 * A number with optional currency marks on either side: a three-letter word or a symbol
 * before it, a symbol or a three-letter word after it. Digit grouping (",", ".", "'",
 * spaces) is captured too, so it is seen and refused, never read as a smaller number.
 */
const MONEY_MENTION =
  /(?:\b([A-Za-z]{3})[ \u00a0]?|([$€£¥])[ \u00a0]?)?(\d(?:[\d.,'\u00a0\u202f ]*\d)?)(?:[ \u00a0]?([$€£¥])|[ \u00a0]?\b([A-Za-z]{3})\b)?/g;

/** A plain non-negative decimal with no grouping. */
const PLAIN_DECIMAL = /^\d+(?:\.\d+)?$/;

/** Longest phrase kept in a max_price_unparsed constraint. */
const PHRASE_MAX = 80;

/** True when code, upper-cased, is in core's ISO 4217 table. */
function isIsoCode(code: string): boolean {
  return parseMoney({ amount: "0", currency: code.toUpperCase() }).ok;
}

/** An ISO 4217 code written in upper case, as a buyer writes a currency on purpose. */
function isUpperCode(word: string | undefined): boolean {
  return word !== undefined && word === word.toUpperCase() && isIsoCode(word);
}

/**
 * Whether a three-letter word next to a number counts as a currency mark. An upper-case
 * ISO code always does. A lower-case or mixed-case one ("usd", but also "pen", "gel",
 * "all", "top", "cup") counts only in a ceiling phrase, so ordinary words next to a number never make a price.
 */
function countsAsCode(word: string | undefined, inCeiling: boolean): boolean {
  return isUpperCode(word) || (word !== undefined && inCeiling && isIsoCode(word));
}

/** One amount in the prompt that may be a price, with what makes it certain or not. */
interface PriceMention {
  readonly text: string;
  readonly money?: Money;
  readonly notes: readonly ExtractionNote[];
}

/**
 * Reads one mention. Certain only when a ceiling word comes right before it, the number is
 * a plain decimal, exactly one upper-case ISO code is written and no symbol, and core's
 * parseMoney accepts it. Returns undefined when the mention is not about price at all
 * (no ceiling word and no currency mark), for example "2 pairs" or "size 44".
 */
function readMention(prompt: string, match: RegExpExecArray): PriceMention | undefined {
  const [text, preWord, preSymbol, number, postSymbol, postWord] = match;
  if (number === undefined) return undefined;
  const symbol = preSymbol ?? postSymbol;
  // A code before the number ("under USD 100", "under usd 100") follows the ceiling word.
  // Any other word before the number ("max 400", "top 3") is not part of the amount, so
  // the ceiling word is looked for right before the number.
  const ceilingBeforeMatch = CEILING_WORDS.test(prompt.slice(0, match.index));
  const preIsCode = countsAsCode(preWord, ceilingBeforeMatch);
  const ceiling =
    preWord !== undefined && !preIsCode
      ? CEILING_WORDS.test(prompt.slice(0, match.index + text.indexOf(number)))
      : ceilingBeforeMatch;
  const codes = [
    ...(preIsCode && preWord !== undefined ? [preWord] : []),
    ...(postWord !== undefined && countsAsCode(postWord, ceiling) ? [postWord] : []),
  ];
  if (!ceiling && codes.length === 0 && symbol === undefined) return undefined;
  const notes: ExtractionNote[] = [];
  if (!ceiling) notes.push("price_phrase_unclear");
  const code = codes.length === 1 && symbol === undefined ? codes[0] : undefined;
  if (code === undefined || code !== code.toUpperCase()) notes.push("price_currency_unclear");
  if (!PLAIN_DECIMAL.test(number)) notes.push("price_number_unclear");
  if (notes.length > 0 || code === undefined) return { text: text.trim(), notes };
  const parsed = parseMoney({ amount: number, currency: code });
  return parsed.ok
    ? { text: text.trim(), money: parsed.value, notes: [] }
    : { text: text.trim(), notes: ["price_number_unclear"] };
}

/**
 * Words and marks that show the buyer has a budget even when no amount was read: ceiling
 * and budget words, currency words and symbols, and amounts in words. Matched as whole
 * words, case-insensitive.
 */
const BUDGET_SIGNAL =
  /(?<![\p{L}\p{N}])(?:budget|within|max(?:imum)?|under|below|up to|at most|less than|no more than|cheaper than|or less|hundred|thousand|dollars?|bucks|euros?|pounds?|quid|zl|zł|zlot(?:y|ys|ych)|złot(?:y|ych|e)|yen|francs?|kronor|kroner|krona|krone|rupees?|pesos?|cents?)(?![\p{L}\p{N}])|[$€£¥]/iu;

/** Characters of context kept on each side of a budget signal in the phrase. */
const SIGNAL_CONTEXT = 30;

/**
 * Fail-closed catch-all: when no ceiling was read
 * from an amount but the prompt shows a budget ("200 dollars max", "within 300 euros",
 * "less than five hundred USD"), the ceiling is recorded as unparsed, never dropped.
 */
function budgetSignal(prompt: string): Constraint | undefined {
  const signal = BUDGET_SIGNAL.exec(prompt);
  if (signal === null) return undefined;
  const from = Math.max(0, signal.index - SIGNAL_CONTEXT);
  const to = signal.index + signal[0].length + SIGNAL_CONTEXT;
  const phrase = prompt.slice(from, to).trim().slice(0, PHRASE_MAX);
  return { kind: "max_price_unparsed", phrase };
}

/**
 * The price ceiling in the prompt. Fails closed: a
 * max_price only when every price mention is certain and they all name the same amount;
 * otherwise a max_price_unparsed constraint with notes, so the budget never counts as met.
 */
function priceFromPrompt(prompt: string): { constraint?: Constraint; notes: ExtractionNote[] } {
  const mentions: PriceMention[] = [];
  for (const match of prompt.matchAll(MONEY_MENTION)) {
    const mention = readMention(prompt, match);
    if (mention !== undefined) mentions.push(mention);
  }
  if (mentions.length === 0) {
    const unparsed = budgetSignal(prompt);
    return unparsed === undefined
      ? { notes: [] }
      : { constraint: unparsed, notes: ["price_unclear"] };
  }
  const notes = new Set<ExtractionNote>(mentions.flatMap((mention) => mention.notes));
  const amounts = new Set(
    mentions.map((m) => (m.money ? `${m.money.minorUnits} ${m.money.currency}` : m.text)),
  );
  if (amounts.size > 1) notes.add("price_ambiguous");
  const first = mentions[0]?.money;
  if (notes.size === 0 && first !== undefined) {
    return { constraint: { kind: "max_price", max: first }, notes: [] };
  }
  const phrase = mentions
    .map((mention) => mention.text)
    .join("; ")
    .slice(0, PHRASE_MAX);
  return { constraint: { kind: "max_price_unparsed", phrase }, notes: [...notes] };
}

/** Adjectives that make "size" part of a product name, not a size: "queen size mattress". */
const SIZE_DESCRIPTORS =
  /\b(?:queen|king|california king|full|twin|double|single|super|travel|trial|sample|one|plus|fun|bite|family|life|pocket|half|mini|regular|standard|economy|jumbo|value)[\s-]+$/i;

/**
 * A measure with a unit right before "size": "32oz size", "1.5 l size", "12-inch size".
 * "size" then names a capacity or dimension, not a clothing or shoe size (Study 1 T15).
 */
const MEASURE_BEFORE_SIZE =
  /(?<![\p{L}\p{N}.,])\d+(?:[.,]\d+)?[ \u00a0-]?(?:fl\.?[ \u00a0]?oz|oz|ounces?|ml|l|liters?|litres?|qt|quarts?|gal|gallons?|cups?|inch(?:es)?|cm|mm|lbs?|kg|g)[\s-]+$/iu;

/**
 * A size value: a number up to three digits with an optional half (".5" or ",5"), or a
 * letter size. Sentence punctuation after it ("size 43.", "size 43, black") is dropped first.
 */
const SIZE_VALUE = /^(?:\d{1,3}(?:[.,]5)?|XXS|XS|S|M|L|XL|XXL|XXXL|[2-5]XL)$/i;

/**
 * "size 44", "size: M", "size XL", "size EU 43", "size uk 9". The region after "size" may
 * be in any case there; the word after it is checked against SIZE_VALUE.
 */
const SIZE_WORD = /\bsize\b[\s:]*(?:(eu|us|uk)\b[\s:]*)?([A-Za-z0-9.,]+)/dgi;
/** Letter sizes, for the "XL size" and "in XL" forms. */
const LETTERS = "XXS|XS|S|M|L|XL|XXL|XXXL|[2-5]XL";
/** "XL size", "M size": an upper-case letter size right before "size" (not "kid's size"). */
const LETTER_THEN_SIZE = new RegExp(`\\b(${LETTERS})\\s+size\\b`, "g");
/** "in XL", "in M": "in" then a letter size in upper case, not "in L.A." or "in M&M". */
const IN_LETTER = new RegExp(`\\bin\\s+(${LETTERS})(?![\\w.&'-])`, "g");
/**
 * "EU 44", "US 10.5", "UK 9", "EU 42,5": a region code in upper case, then a number. A
 * three-letter word after it ("US 10 USD") is a currency, not a size, except "pcs"
 * ("US 10 pcs"). A comma or period after the number ends it unless a digit follows.
 */
const REGION_SIZE =
  /\b(EU|US|UK)[ \u00a0]?(\d{1,2}(?:[.,]5)?)(?!\d|[.,]\d|[ \u00a0]?(?![Pp][Cc][Ss]\b)[A-Za-z]{3}\b)/g;
/** "43 EU", "9.5 UK", "42,5 EU": a number, then a region code in upper case. */
const SIZE_REGION = /(?<![\d.,])(\d{1,2}(?:[.,]5)?)[ \u00a0]?(EU|US|UK)\b/dg;
/**
 * "US Men's size 10.5", "UK Women's size 6", "EU mens size 44": a
 * region code in upper case, a men's or women's word, then "size" and a number. The size has
 * that system. The number is also read by SIZE_WORD, without a system; oneSize merges both.
 */
const REGION_GENDER_SIZE =
  /\b(EU|US|UK)[ \u00a0]+(?:[Mm]en|[Ww]omen|[Ll]adies)(?:'s|\u2019s|s|'|\u2019)?[ \u00a0]+[Ss]ize\b[\s:]*(\d{1,2}(?:[.,]5)?)(?![\d]|[.,]\d)/g;
/**
 * Any number right after "EU", "US" or "UK" in any case, whatever follows. It is always the
 * size, never a quantity, even where REGION_SIZE
 * makes no size of it.
 */
const REGION_NUMBER = /\b(?:EU|US|UK)[ \u00a0]?(\d{1,3}(?:[.,]5)?)/dgi;

/** One size read from the prompt. value uses "." for halves; letter sizes are upper case. */
interface SizeMention {
  readonly value: string;
  readonly system?: SizeSystem;
}

function sizeSystem(region: string | undefined): SizeSystem | undefined {
  const upper = region?.toUpperCase();
  return upper === "EU" || upper === "UK" || upper === "US" ? upper : undefined;
}

function sizeMention(value: string, region?: string): SizeMention {
  const system = sizeSystem(region);
  const normalized = value.replace(",", ".").toUpperCase();
  return system === undefined ? { value: normalized } : { value: normalized, system };
}

/**
 * Merges the sizes read: one value, and at most one system ("size 43 (EU 43)" is EU 43).
 * Two values, or two systems, give no size.
 */
function oneSize(mentions: readonly SizeMention[]): SizeMention | "several" | undefined {
  const values = new Set(mentions.map((mention) => mention.value));
  const systems = new Set(
    mentions.flatMap((mention) => (mention.system === undefined ? [] : [mention.system])),
  );
  const [value] = values;
  if (value === undefined) return undefined;
  if (values.size > 1 || systems.size > 1) return "several";
  const [system] = systems;
  return system === undefined ? { value } : { value, system };
}

/**
 * The size in the prompt, from explicit size phrases only: numbers after "size", "size EU/US/UK", "EU", "US" or
 * "UK", "US Men's size" and the like, or before "EU", "US" or "UK"; halves as ".5" or ",5"; letter sizes only as
 * "size XL", "XL size" or "in XL". "queen size mattress", "one size fits all" and
 * "iPhone XS" never make a size. Several different sizes give no constraint.
 */
function sizeFromPrompt(prompt: string): {
  constraint?: Constraint;
  notes: ExtractionNote[];
  sizes?: number;
} {
  const mentions: SizeMention[] = [];
  let unclear = false;
  for (const match of prompt.matchAll(SIZE_WORD)) {
    const before = prompt.slice(0, match.index);
    if (SIZE_DESCRIPTORS.test(before) || MEASURE_BEFORE_SIZE.test(before)) continue;
    const value = match[2]?.replace(/[.,]+$/, "");
    if (value !== undefined && SIZE_VALUE.test(value)) {
      // A region makes sense only before a number: "size EU M" is not a size.
      if (match[1] !== undefined && !/^\d/.test(value)) unclear = true;
      else mentions.push(sizeMention(value, match[1]));
    } else unclear = true;
  }
  for (const match of prompt.matchAll(REGION_SIZE)) {
    if (match[2]) mentions.push(sizeMention(match[2], match[1]));
  }
  for (const match of prompt.matchAll(SIZE_REGION)) {
    if (match[1]) mentions.push(sizeMention(match[1], match[2]));
  }
  for (const match of prompt.matchAll(REGION_GENDER_SIZE)) {
    if (match[2]) mentions.push(sizeMention(match[2], match[1]));
  }
  for (const match of prompt.matchAll(LETTER_THEN_SIZE)) {
    if (match[1]) mentions.push(sizeMention(match[1]));
  }
  for (const match of prompt.matchAll(IN_LETTER))
    if (match[1]) mentions.push(sizeMention(match[1]));
  const size = oneSize(mentions);
  // One clear size is read even next to an unclear "size..." phrase, as before.
  if (size !== undefined && size !== "several") {
    return {
      constraint: {
        kind: "variant_option",
        name: "Size",
        value: size.value,
        ...(size.system !== undefined ? { system: size.system } : {}),
      },
      notes: [],
    };
  }
  if (size === "several" && !unclear) {
    // Several clear sizes: one per item in a request for several items (sizesPerItem).
    return { notes: ["size_unclear"], sizes: new Set(mentions.map((m) => m.value)).size };
  }
  return { notes: size === "several" || unclear ? ["size_unclear"] : [] };
}

/** Number words a buyer writes for a quantity, up to core's per-line maximum. */
const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

/** "quantity 3", "qty: 3", "quantity of 2". The word after is checked as a count. */
const QUANTITY_WORD = /\b(?:quantity|qty)\b\.?(?:[\s:]+of)?[\s:]*([\p{L}\p{N}.,]+)/giu;
/**
 * "2 pairs", "three units", "4 pieces", "2 pcs". Only plural nouns (and "1 pair"), so
 * "3 piece set" or "4 pack" (a product, not a count) never make a quantity.
 */
const QUANTITY_NOUN =
  /(?<![\p{L}\p{N}.,])([\p{L}\p{N}]+)[ \u00a0]+(pairs?|units|pieces|pcs)(?![\p{L}\p{N}])/dgiu;

/** Largest quantity per cart line (core LineQuantityRange). */
const QUANTITY_LIMIT = 10;

/** A count from digits or a number word, or undefined when the text is not a whole number. */
function readCount(text: string): number | undefined {
  // Sentence punctuation after the word ("quantity 2.") is not part of it.
  const word = text.replace(/[.,]+$/, "");
  if (/^\d{1,3}$/.test(word)) return Number(word);
  return NUMBER_WORDS[word.toLowerCase()];
}

/** Index in the prompt where the first capture group starts (the pattern has the d flag). */
function groupStart(match: RegExpMatchArray): number | undefined {
  return match.indices?.[1]?.[0];
}

/**
 * Where every size value read by "size N" or "EU/US/UK N" (any case) starts, including sizes the
 * size rule later drops (several sizes, "queen size"). The quantity never reads these
 * digits: "size 10 units" is size 10, not 10 units.
 */
function sizeValueStarts(prompt: string): Set<number | undefined> {
  const starts = new Set<number | undefined>();
  for (const match of prompt.matchAll(SIZE_WORD)) starts.add(match.indices?.[2]?.[0]);
  for (const match of prompt.matchAll(REGION_NUMBER)) starts.add(groupStart(match));
  for (const match of prompt.matchAll(SIZE_REGION)) starts.add(groupStart(match));
  starts.delete(undefined);
  return starts;
}

/**
 * The quantity in the prompt, fail closed: 1 unless exactly
 * one quantity from 1 to 10 is read from "quantity N", "qty N" or "N pairs/units/pieces/pcs".
 * Several different quantities, a value out of range, or a quantity word followed by
 * something that is not a number give 1 and the note "quantity_unclear". "1 pair" is 1.
 * A number that is also a size value ("size 10 units", "mens size 10 pcs") is never a
 * quantity: it gives 1 and "quantity_unclear".
 */
function quantityFromPrompt(prompt: string): { quantity: number; notes: ExtractionNote[] } {
  const values = new Set<number>();
  const sizes = sizeValueStarts(prompt);
  let unclear = false;
  for (const match of prompt.matchAll(QUANTITY_WORD)) {
    const count = readCount(match[1] ?? "");
    if (count === undefined) unclear = true;
    else values.add(count);
  }
  for (const match of prompt.matchAll(QUANTITY_NOUN)) {
    const count = readCount(match[1] ?? "");
    // "running pairs" is not a count; only a number before the noun is read.
    if (count === undefined) continue;
    // "size 10 units": the digits are the size, so they are never also the quantity.
    if (sizes.has(groupStart(match))) unclear = true;
    else if (match[2]?.toLowerCase() === "pair" && count !== 1) unclear = true;
    else values.add(count);
  }
  const [only] = values;
  if (!unclear && values.size === 1 && only !== undefined && only >= 1 && only <= QUANTITY_LIMIT) {
    return { quantity: only, notes: [] };
  }
  return { quantity: 1, notes: unclear || values.size > 0 ? ["quantity_unclear"] : [] };
}

/**
 * "quantity 1 each", "qty: 2 each": the buyer's quantity is per item. Only this form makes a
 * request for several cart lines.
 */
const EACH_QUANTITY =
  /\b(?:quantity|qty)\b\.?(?:[\s:]+of)?[\s:]*[\p{L}\p{N}]+[ \u00a0]+each(?![\p{L}\p{N}])/iu;

/** The end of a sentence: ".", "!", "?" or ";" before a space or the end ("1.0L" is not). */
const SENTENCE_END = /[.!?;](?:\s|$)/u;

/** "between 75 USD and 90 USD": a range, whose "and" never joins two items. */
const RANGE = /\bbetween\b[^,]*?\band\b/giu;

/** "and" or "&" between two words: what joins two items in a list. */
const ITEM_AND = /\s(?:and|&)\s/giu;

/**
 * A comma part that continues the item list: it starts with "and", "&", an article, "the",
 * a number word or digits (", a size 02 dripper", ", and 100 filters"), or holds an "and"
 * itself (", socks and a hat"). Any other part ends the list (", keeping the subtotal").
 */
const LIST_PART =
  /^\s*(?:(?:and|&|a|an|the|one|two|three|four|five|six|seven|eight|nine|ten)\s|\d)/iu;

/**
 * How many items the buyer names before "quantity N each", deterministically, never from
 * the model. The items are read from the sentence that holds the phrase, up to the
 * phrase: its first comma part, then every comma part that continues the list
 * (LIST_PART), counting one item per part plus one per "and" or "&" inside it. "between X
 * and Y" is a range, not two items. Examples: "shoes and socks, quantity 1 each" is 2; "a
 * kettle, a size 02 dripper, and 100 filters under 75 USD total, quantity 1 each" is 3;
 * "shoes and a pair of socks, keeping the subtotal between 75 and 90 USD, quantity 1
 * each" is 2. Known limit: an "and" inside one item ("black and white sneakers") counts
 * as another item.
 */
function itemsBefore(prompt: string, end: number): number {
  const sentences = prompt.slice(0, end).split(SENTENCE_END);
  const sentence = sentences.findLast((part) => part.trim().length > 0) ?? "";
  const parts = sentence.replace(RANGE, "between").split(",");
  let items = 0;
  for (const [index, part] of parts.entries()) {
    if (index > 0 && !LIST_PART.test(part) && part.match(ITEM_AND) === null) break;
    const words = part.replace(/^\s*(?:and|&)\s/iu, "");
    if (words.trim().length === 0) continue;
    items += 1 + (` ${words} `.match(ITEM_AND)?.length ?? 0);
  }
  return items;
}

/**
 * The quantity per cart line and the number of lines in the prompt, fail closed.
 * Lines are more than 1 only when the quantity is read with certainty from "quantity N
 * each" and items are named before it (itemsBefore). More than 10 items (core's limit per
 * cart and the session's line cap) give quantity 1, one line and "quantity_unclear".
 */
function linesFromPrompt(prompt: string): {
  quantity: number;
  lines: number;
  notes: ExtractionNote[];
} {
  const quantity = quantityFromPrompt(prompt);
  const each = EACH_QUANTITY.exec(prompt);
  if (each === null || quantity.notes.length > 0) return { ...quantity, lines: 1 };
  const items = itemsBefore(prompt, each.index);
  if (items > QUANTITY_LIMIT) return { quantity: 1, lines: 1, notes: ["quantity_unclear"] };
  return { ...quantity, lines: Math.max(1, items) };
}

/**
 * Constraints from the buyer's prompt: a price ceiling and a size, read deterministically.
 * Anything else stays with the model as intent and is not checked.
 */
function fromPrompt(prompt: string): {
  constraints: Constraint[];
  notes: ExtractionNote[];
  sizes?: number;
} {
  const price = priceFromPrompt(prompt);
  const size = sizeFromPrompt(prompt);
  const constraints: Constraint[] = [];
  if (price.constraint) constraints.push(price.constraint);
  if (size.constraint) constraints.push(size.constraint);
  return {
    constraints,
    notes: [...price.notes, ...size.notes],
    ...(size.sizes !== undefined ? { sizes: size.sizes } : {}),
  };
}

/** Constraints from local preferences. Sizes need a category, which a task does not name. */
function fromPreferences(task: ShoppingTask): {
  constraints: Constraint[];
  notes: ExtractionNote[];
} {
  const preferences = task.preferences;
  const constraints: Constraint[] = [];
  const notes: ExtractionNote[] = [];
  if (preferences === undefined) return { constraints, notes };
  if (preferences.budget !== undefined) {
    constraints.push({ kind: "max_price", max: preferences.budget });
  }
  if (preferences.shipToCountry !== undefined) {
    constraints.push({ kind: "ship_to", country: preferences.shipToCountry });
  }
  if (preferences.brandsInclude !== undefined && preferences.brandsInclude.length > 0) {
    constraints.push({ kind: "brand_include", brands: preferences.brandsInclude });
  }
  if (preferences.brandsExclude !== undefined && preferences.brandsExclude.length > 0) {
    constraints.push({ kind: "brand_exclude", brands: preferences.brandsExclude });
  }
  if (preferences.sizes !== undefined && Object.keys(preferences.sizes).length > 0) {
    notes.push("size_preferences_not_applied");
  }
  return { constraints, notes };
}

/** One constraint per key: a later source never overrides an earlier one. */
function constraintKey(constraint: Constraint): string {
  if (constraint.kind === "variant_option") {
    return `variant_option:${constraint.name.trim().toLowerCase()}`;
  }
  // An unparsed ceiling and a parsed one are the same key: a task's explicit max_price
  // wins over it, and it wins over a preferences budget (fail closed).
  return constraint.kind === "max_price_unparsed" ? "max_price" : constraint.kind;
}

/** Notes about the price in the prompt, which a task's own max_price makes moot. */
const PRICE_NOTES: ReadonlySet<ExtractionNote> = new Set<ExtractionNote>([
  "price_currency_unclear",
  "price_number_unclear",
  "price_phrase_unclear",
  "price_ambiguous",
  "price_unclear",
]);

/**
 * Builds the run's constraints from a task, deterministically. Precedence per key:
 * task.constraints, then the prompt, then preferences (the task's explicit constraints win,
 * ADR-001 decision 6). A price without an upper-case ISO currency code is not guessed.
 * When task.constraints has a max_price, the prompt's price notes are dropped: the task's
 * ceiling is the one checked, so "the budget could not be read" would be wrong.
 * quantity and lines come from the prompt only (linesFromPrompt). sizesPerItem is set when
 * the prompt names several clear sizes and no more of them than lines.
 */
export function extractConstraints(task: ShoppingTask): ConstraintExtraction {
  const fromWords = fromPrompt(task.prompt);
  const taskPrice = (task.constraints ?? []).some((constraint) => constraint.kind === "max_price");
  const prompt = taskPrice
    ? { ...fromWords, notes: fromWords.notes.filter((note) => !PRICE_NOTES.has(note)) }
    : fromWords;
  const preferences = fromPreferences(task);
  const layers: readonly (readonly [ConstraintSource, readonly Constraint[]])[] = [
    ["task", task.constraints ?? []],
    ["prompt", prompt.constraints],
    ["preferences", preferences.constraints],
  ];
  const seen = new Set<string>();
  const constraints: Constraint[] = [];
  const sources: ConstraintSource[] = [];
  for (const [source, list] of layers) {
    for (const constraint of list) {
      const key = constraintKey(constraint);
      if (source !== "task" && seen.has(key)) continue;
      seen.add(key);
      constraints.push(constraint);
      sources.push(source);
    }
  }
  const quantity = linesFromPrompt(task.prompt);
  return {
    constraints,
    sources,
    notes: [...prompt.notes, ...preferences.notes, ...quantity.notes],
    quantity: quantity.quantity,
    lines: quantity.lines,
    ...(quantity.lines > 1 && fromWords.sizes !== undefined && fromWords.sizes <= quantity.lines
      ? { sizesPerItem: true }
      : {}),
  };
}

function describe(money: Money): string {
  return `${money.amount} ${money.currency}`;
}

function checkPrice(
  max: Money,
  variant: Variant,
  searchPrice: Money | undefined,
): Omit<ConstraintCheck, "constraint"> {
  // when search and the product page disagree, the product page price is judged.
  const page =
    searchPrice === undefined
      ? ""
      : `; search showed ${describe(searchPrice)}, the product page ${describe(variant.price)}, and Tote uses the product page price`;
  if (variant.price.currency !== max.currency) {
    return {
      status: "unknown",
      evidence: `variant price is in ${variant.price.currency}, max_price is in ${max.currency}; Tote does not convert currencies${page}`,
    };
  }
  const met = variant.price.minorUnits <= max.minorUnits;
  return {
    status: met ? "met" : "unmet",
    evidence: `variant price ${describe(variant.price)} is ${met ? "at most" : "above"} max_price ${describe(max)}${page}`,
  };
}

/** A buyer size Tote compares as a number: "43", "42.5", optionally with a system. */
const NUMERIC_SIZE = /^\d{1,3}(?:[.,]5)?$/;

function checkOption(
  name: string,
  value: string,
  system: SizeSystem | undefined,
  variant: Variant,
): Omit<ConstraintCheck, "constraint"> {
  // Fail closed: a name that is not plain ASCII after
  // NFKC may be a lookalike of the constraint name that folding cannot catch, so no option
  // of this variant decides. Listed size names such as "größe" are readable.
  if (!variant.options.every((candidate) => untrustedNameReadable(candidate.name))) {
    return {
      status: "unknown",
      evidence:
        "variant has an option name that is not plain ASCII, so its options are not compared",
    };
  }
  const isSize = name.trim().toLowerCase() === "size";
  // A Size constraint reads every option whose name is a listed size name ("Shoe size",
  // "EU size", "Talla"); any other constraint reads options with its exact name.
  const named = variant.options.filter((candidate) =>
    isSize
      ? untrustedSizeOption(candidate.name) !== undefined
      : untrustedEquals(candidate.name, name),
  );
  const [option] = named;
  if (option === undefined) {
    return {
      status: "unknown",
      evidence: isSize ? "variant has no size option" : `variant has no option named "${name}"`,
    };
  }
  // Two options that normalize to the same name are not one label: if their values
  // disagree, none of them decides. Two size options whose names name
  // different systems ("EU size", "US size") do not decide either.
  const nameSystems = new Set(named.map((other) => untrustedSizeOption(other.name)?.system));
  if (named.some((other) => !untrustedSame(other.value, option.value)) || nameSystems.size > 1) {
    return {
      status: "unknown",
      evidence: isSize
        ? "variant has more than one size option with different values or systems"
        : `variant has more than one option named "${name}" with different values`,
    };
  }
  const wanted = system === undefined ? value : `${system} ${value}`;
  const nameSystem = untrustedSizeOption(option.name)?.system;
  if (isSize && (system !== undefined || nameSystem !== undefined || NUMERIC_SIZE.test(value))) {
    const status = untrustedSizeStatus(option.value, value, system, nameSystem);
    const listed = untrustedSizeSystemOf(option.value, nameSystem);
    const otherSystem = listed !== undefined && system !== undefined && listed !== system;
    const dual = untrustedDualSize(option.value);
    return {
      status,
      evidence:
        status !== "unknown"
          ? `variant size option ${status === "met" ? "equals" : "does not equal"} "${wanted}"${dual ? ` in ${system ?? ""} sizes` : ""}`
          : dual && system === undefined
            ? `the shop lists this size in two systems and the buyer's size "${wanted}" names none; Tote does not guess the system`
            : otherSystem
              ? `the shop lists sizes in ${listed}, the buyer asked for "${wanted}"; Tote does not convert ${listed} sizes to ${system}, because conversions differ by brand`
              : `variant size option does not name the same size system as "${wanted}"; Tote does not convert sizes`,
    };
  }
  const met = untrustedEquals(option.value, value);
  return {
    status: met ? "met" : "unmet",
    evidence: `variant ${isSize ? "size option" : `option "${name}"`} ${met ? "equals" : "does not equal"} "${value}"`,
  };
}

function checkBrand(
  include: boolean,
  brands: readonly string[],
  product: Product,
): Omit<ConstraintCheck, "constraint"> {
  const vendor = product.vendor;
  if (vendor === undefined) {
    return { status: "unknown", evidence: "product has no vendor field" };
  }
  const listed = brands.some((brand) => untrustedEquals(vendor, brand));
  if (include) {
    return {
      status: listed ? "met" : "unmet",
      evidence: `product vendor is ${listed ? "one of" : "none of"} the included brands`,
    };
  }
  return {
    status: listed ? "unmet" : "met",
    evidence: `product vendor is ${listed ? "one of" : "none of"} the excluded brands`,
  };
}

function checkOne(
  constraint: Constraint,
  product: Product,
  variant: Variant,
  facts: CheckFacts,
): Omit<ConstraintCheck, "constraint"> {
  switch (constraint.kind) {
    case "max_price":
      return checkPrice(constraint.max, variant, facts.searchPrice);
    case "variant_option":
      if (facts.sizeOutcome !== undefined && constraint.name.trim().toLowerCase() === "size") {
        return {
          status: "unmet",
          evidence:
            facts.sizeOutcome === "unavailable"
              ? "the product page lists the buyer's size as not available"
              : "the product page lists no value equal to the buyer's size",
        };
      }
      return checkOption(constraint.name, constraint.value, constraint.system, variant);
    case "ship_to":
      // Only the store's structured message code decides "unmet"; nothing can make it
      // "met", since no catalog, cart or checkout field confirms a destination.
      // Otherwise it is deferred to the merchant's checkout.
      return facts.undeliverable === true
        ? {
            status: "unmet",
            evidence:
              "the store's cart or checkout for this variant reported address_undeliverable: no delivery option for the destination",
          }
        : {
            status: "deferred",
            evidence: `delivery to ${constraint.country} is confirmed by the merchant after the buyer enters an address at checkout; catalog data has no shipping field`,
          };
    case "deliver_by":
      return {
        status: "unknown",
        evidence: "catalog data has no delivery date (ADR-001 open question Q-2)",
      };
    case "free_returns":
      return {
        status: "unknown",
        evidence: "catalog data has no return terms (ADR-001 open question Q-2)",
      };
    case "brand_include":
      return checkBrand(true, constraint.brands, product);
    case "brand_exclude":
      return checkBrand(false, constraint.brands, product);
    case "max_price_unparsed":
      return {
        status: "unknown",
        evidence:
          "the buyer's price limit could not be read with certainty, so the budget is not checked",
      };
  }
}

/** What the session knows about a variant beyond its catalog record. */
export interface CheckFacts {
  /** The store reported address_undeliverable for this variant in this run. */
  readonly undeliverable?: boolean;
  /** The search price, when the product page price (variant.price) differs. */
  readonly searchPrice?: Money;
  /** What product.options said about the buyer's size for this product. */
  readonly sizeOutcome?: "unavailable" | "absent";
  /**
   * The request names several items (SessionState.lines above 1). A Size constraint then
   * applies only to products that have a size option (sizeApplies).
   */
  readonly multiItem?: boolean;
}

/**
 * Whether the buyer's size can apply to this product, fail closed. It does not
 * apply only when Tote can see that the product has no size option: every option name of
 * the variant, of the product's other variants and of product.options and product.selected
 * is readable (untrustedNameReadable) and not size-like (untrustedSizeLikeName), no option
 * value is size-like (untrustedSizeLikeValue: a numeric or letter size, or the buyer's own
 * value), and the variant lists options or is the product's only variant with no
 * product.options. A product with several variants and no options shown, an unreadable or
 * size-like name, or a size-like value keeps the Size check.
 */
function sizeApplies(product: Product, variant: Variant, value: string): boolean {
  const variants = [variant, ...product.variants.filter((other) => other.id !== variant.id)];
  const names = [
    ...variants.flatMap((each) => each.options.map((option) => option.name)),
    ...(product.options ?? []).map((option) => option.name),
    ...(product.selected ?? []).map((option) => option.name),
  ];
  const values = [
    ...variants.flatMap((each) => each.options.map((option) => option.value)),
    ...(product.options ?? []).flatMap((option) => option.values.map((entry) => entry.label)),
    ...(product.selected ?? []).map((option) => option.label),
  ];
  if (names.some((name) => !untrustedNameReadable(name) || untrustedSizeLikeName(name))) {
    return true;
  }
  if (values.some((each) => untrustedSizeLikeValue(each, value))) return true;
  const visible =
    variant.options.length > 0 ||
    (product.variants.length <= 1 && (product.options ?? []).length === 0);
  return !visible;
}

/**
 * Checks every constraint against one variant sold by shop. "unknown" never counts as met:
 * the verdict is "violates" if any check is unmet, else "incomplete" if any is unknown,
 * else "satisfies_pending_shipping" if a ship_to check is deferred, else "satisfies". Money
 * is compared in minor units, in one currency only. facts.undeliverable makes a ship_to
 * check "unmet"; facts.searchPrice is named in the max_price evidence. With
 * facts.multiItem, a Size constraint that does not apply to the product (sizeApplies) is
 * left out of checks and listed in notApplicable.
 */
export function checkConstraints(
  constraints: readonly Constraint[],
  product: Product,
  variant: Variant,
  shop: ShopDomain,
  facts: CheckFacts = {},
): ConstraintResult {
  const notApplicable = constraints.filter(
    (constraint) =>
      facts.multiItem === true &&
      facts.sizeOutcome === undefined &&
      constraint.kind === "variant_option" &&
      constraint.name.trim().toLowerCase() === "size" &&
      !sizeApplies(product, variant, constraint.value),
  );
  const checks = constraints
    .filter((constraint) => !notApplicable.includes(constraint))
    .map((constraint) => ({
      constraint,
      ...checkOne(constraint, product, variant, facts),
    }));
  const verdict: Verdict = checks.some((check) => check.status === "unmet")
    ? "violates"
    : checks.some((check) => check.status === "unknown")
      ? "incomplete"
      : checks.some((check) => check.status === "deferred")
        ? "satisfies_pending_shipping"
        : "satisfies";
  return {
    productId: product.id,
    variantId: variant.id,
    shop,
    checks,
    verdict,
    ...(notApplicable.length > 0 ? { notApplicable } : {}),
  };
}
