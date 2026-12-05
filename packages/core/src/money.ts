import { UcpError } from "./errors.js";
import type { Money } from "./index.js";
import { isRecord } from "./json.js";

/**
 * ISO 4217 minor-unit exponents of active currency codes. Codes not listed here are
 * rejected: core never guesses an exponent (ADR-001 decision 6). Source: ISO 4217 List One
 * as published by SIX, Pblshd 2026-09-17 (https://www.six-group.com/dam/download/
 * financial-information/data-center/iso-currrency/lists/list-one.xml), checked row by row
 * in the internal T-03 fixtures critic review. Codes whose minor unit is N.A. (XAU, XDR and
 * the like) are left out. ANG and BGN are historic (amendments 176 and 180).
 */
const ZERO_DECIMALS = "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF";
const THREE_DECIMALS = "BHD IQD JOD KWD LYD OMR TND";
const FOUR_DECIMALS = "CLF UYW";
const TWO_DECIMALS =
  "AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BMD BND BOB BOV BRL BSD BTN BWP " +
  "BYN BZD CAD CDF CHE CHF CHW CNY COP COU CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD " +
  "FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD " +
  "KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD " +
  "NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP " +
  "SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD USN UYU UZS VED " +
  "VES WST XAD XCD XCG YER ZAR ZMW ZWG";

const EXPONENTS: ReadonlyMap<string, number> = new Map([
  ...ZERO_DECIMALS.split(" ").map((code) => [code, 0] as const),
  ...TWO_DECIMALS.split(" ").map((code) => [code, 2] as const),
  ...THREE_DECIMALS.split(" ").map((code) => [code, 3] as const),
  ...FOUR_DECIMALS.split(" ").map((code) => [code, 4] as const),
]);

/** The ISO 4217 exponent, or undefined for an unknown code. */
export function currencyExponent(currency: string): number | undefined {
  return EXPONENTS.get(currency);
}

function formatMinor(minorUnits: number, exponent: number): string {
  const sign = minorUnits < 0 ? "-" : "";
  const digits = String(Math.abs(minorUnits));
  if (exponent === 0) return `${sign}${digits}`;
  const padded = digits.padStart(exponent + 1, "0");
  return `${sign}${padded.slice(0, -exponent)}.${padded.slice(-exponent)}`;
}

/**
 * Builds Money from an integer in the currency's minor unit: 8900 USD gives "89.00",
 * 1500 JPY gives "1500". Throws "invalid_response" for a non-integer, a negative amount
 * (T-06 critic item 3: a negative price would pass max_price) or an unknown currency,
 * because the inputs come from a UCP response. 0 is valid, a free variant.
 */
export function moneyFromMinorUnits(minorUnits: unknown, currency: unknown): Money {
  const money = signedMoneyFromMinorUnits(minorUnits, currency);
  if (money.minorUnits < 0) {
    throw new UcpError("invalid_response", {
      message: "A price or total is negative.",
    });
  }
  return money;
}

/**
 * Checks a wire amount whose sign Tote does not read, such as a totals entry other than
 * subtotal and total (for example "items_discount"; the UCP docs example shows only 0, so
 * the sign of a real discount is not documented). Same checks as moneyFromMinorUnits
 * except the sign. Throws "invalid_response".
 */
export function checkSignedMinorUnits(minorUnits: unknown, currency: unknown): void {
  signedMoneyFromMinorUnits(minorUnits, currency);
}

function signedMoneyFromMinorUnits(minorUnits: unknown, currency: unknown): Money {
  if (typeof minorUnits !== "number" || !Number.isSafeInteger(minorUnits)) {
    throw new UcpError("invalid_response", {
      message: "A money amount is not an integer in minor units.",
    });
  }
  if (typeof currency !== "string") {
    throw new UcpError("invalid_response", {
      message: "A money amount has no currency.",
    });
  }
  const exponent = currencyExponent(currency);
  if (exponent === undefined) {
    throw new UcpError("invalid_response", {
      message: "A money amount has an unknown ISO 4217 currency code.",
    });
  }
  return { minorUnits, amount: formatMinor(minorUnits, exponent), currency };
}

/**
 * Parses the catalog money object { "amount": 8999, "currency": "USD" } (variant price and
 * list_price, and each end of price_range).
 */
export function parseMoneyObject(value: unknown): Money {
  if (!isRecord(value)) {
    throw new UcpError("invalid_response", { message: "A money value is not an object." });
  }
  return moneyFromMinorUnits(value["amount"], value["currency"]);
}

/**
 * Builds Money from a major-unit decimal string typed by a person or taken from config,
 * for example money("200.00", "PLN"). Throws "invalid_input" for more decimals than the
 * currency has, a negative or malformed amount, or an unknown currency.
 */
export function money(amount: string, currency: string): Money {
  const exponent = typeof currency === "string" ? currencyExponent(currency) : undefined;
  if (exponent === undefined) {
    throw new UcpError("invalid_input", {
      message: "The currency is not a known ISO 4217 code.",
      hint: 'Use an uppercase ISO 4217 code such as "USD" or "PLN".',
    });
  }
  const match = typeof amount === "string" ? /^([0-9]{1,15})(?:\.([0-9]+))?$/.exec(amount) : null;
  const whole = match?.[1];
  const fraction = match?.[2] ?? "";
  if (whole === undefined || fraction.length > exponent) {
    throw new UcpError("invalid_input", {
      message: "The amount is not a non-negative decimal with the currency's number of decimals.",
      hint: 'Use a decimal string such as "89.99" (or "1500" for JPY).',
    });
  }
  const minorUnits = Number(whole + fraction.padEnd(exponent, "0"));
  if (!Number.isSafeInteger(minorUnits)) {
    throw new UcpError("invalid_input", { message: "The amount is too large." });
  }
  return { minorUnits, amount: formatMinor(minorUnits, exponent), currency };
}

/**
 * Checks a Money value from a caller before it goes on the wire: a non-negative integer of
 * minor units, a known currency, and an amount string that matches minorUnits.
 */
export function checkOutboundMoney(value: Money): Money {
  const exponent = currencyExponent(value.currency);
  if (
    exponent === undefined ||
    !Number.isSafeInteger(value.minorUnits) ||
    value.minorUnits < 0 ||
    formatMinor(value.minorUnits, exponent) !== value.amount
  ) {
    throw new UcpError("invalid_input", {
      message: "The price filter is not a consistent Money value.",
      hint: 'Build price filters with parseMoney({ amount: "200.00", currency: "USD" }).',
    });
  }
  return value;
}
