import { describe, expect, it } from "vitest";
import { extractConstraints } from "../src/index.js";

// T-05 review R2-1: one prompt per budget signal in the catch-all list, so dropping any
// single word or symbol from the list fails a test. Amounts are spelled out ("fifty"), so
// no digit-based price mention is read and only the signal itself can trigger the rule.

/** Ceiling and budget words, placed before the amount. */
const CEILING_WORDS = [
  "budget",
  "within",
  "max",
  "maximum",
  "under",
  "below",
  "up to",
  "at most",
  "less than",
  "no more than",
  "cheaper than",
];

/** Currency words and amounts in words, placed after "fifty". */
const TRAILING_WORDS = [
  "or less",
  "hundred",
  "thousand",
  "dollar",
  "dollars",
  "bucks",
  "euro",
  "euros",
  "pound",
  "pounds",
  "quid",
  "zl",
  "zł",
  "zloty",
  "zlotys",
  "zlotych",
  "złoty",
  "złotych",
  "złote",
  "yen",
  "franc",
  "francs",
  "kronor",
  "kroner",
  "krona",
  "krone",
  "rupee",
  "rupees",
  "peso",
  "pesos",
  "cent",
  "cents",
];

const SYMBOLS = ["$", "€", "£", "¥"];

const PROMPTS = [
  ...CEILING_WORDS.map((word) => `a lamp, ${word} fifty`),
  ...TRAILING_WORDS.map((word) => `a lamp, fifty ${word}`),
  ...SYMBOLS.map((symbol) => `a lamp, ${symbol} fifty`),
];

describe("extractConstraints: every budget signal word", () => {
  it("reads no ceiling from the control prompt without a signal", () => {
    expect(extractConstraints({ prompt: "a lamp, fifty" })).toEqual({
      constraints: [],
      sources: [],
      notes: [],
      quantity: 1,
      lines: 1,
    });
  });

  it.each(PROMPTS)("records %j as an unparsed ceiling", (prompt) => {
    const result = extractConstraints({ prompt });
    expect(result.constraints.map((c) => c.kind)).toEqual(["max_price_unparsed"]);
    expect(result.notes).toEqual(["price_unclear"]);
  });
});
