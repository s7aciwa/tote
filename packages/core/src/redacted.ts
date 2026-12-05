import { inspect } from "node:util";
import { UcpError } from "./errors.js";
import { dropHiddenCharacters } from "./hidden.js";
import type { Logger, Redacted, Secret } from "./index.js";

const REDACTED = "[redacted]";
/** Shorter values are not registered: they would redact ordinary words in log lines. */
const MIN_REGISTERED_LENGTH = 6;
/**
 * Most values the scrubber holds (T-04 review item 6). A registered value is never removed:
 * dropping one would let that secret reach logs and model text again (T-06c critic finding
 * 1). When a registration would go past this number, it fails closed with invalid_response
 * and registers nothing. One continue_url registers at most 69 values (registerUrlSecret),
 * so this covers well over a hundred hostile URLs and thousands of ordinary ones. Restart
 * the process to start again.
 */
export const MAX_REGISTERED_VALUES = 10_000;
/** Registered value to its folded spelling (foldSpelling). */
const registered = new Map<string, string>();
/** Registered values, longest first. Rebuilt only after the set of values changes. */
let rawLongestFirst: readonly string[] | undefined;
/** Folded spellings of at least MIN_REGISTERED_LENGTH characters, longest first. */
let foldedLongestFirst: readonly string[] | undefined;

/**
 * Registers secret strings with the log scrubber, all or none, so each string, and any
 * spelling of it with the same foldSpelling, is redacted wherever it appears in a log field
 * or merchant text (ADR-001 decision 7). Values shorter than 6 characters and values
 * already registered are skipped. Throws invalid_response, registering nothing, when the
 * new values would take the registry past MAX_REGISTERED_VALUES.
 */
export function registerSecretValues(values: Iterable<string>): void {
  const fresh = new Set<string>();
  for (const value of values) {
    if (value.length >= MIN_REGISTERED_LENGTH && !registered.has(value)) fresh.add(value);
  }
  if (fresh.size === 0) return;
  if (registered.size + fresh.size > MAX_REGISTERED_VALUES) {
    throw new UcpError("invalid_response", {
      message: "Tote holds too many secrets to redact another one safely.",
      hint: "Restart Tote to start a new session.",
    });
  }
  for (const value of fresh) registered.set(value, foldSpelling(value));
  rawLongestFirst = undefined;
  foldedLongestFirst = undefined;
}

/** Registers one secret string (registerSecretValues). */
export function registerSecretValue(value: string): void {
  registerSecretValues([value]);
}

/** Number of values the scrubber holds now. For tests of the cap. */
export function registeredValueCount(): number {
  return registered.size;
}

/** One percent escape, such as "%2D" or "%2d". */
const PERCENT_ESCAPE = /%[0-9A-Fa-f]{2}/g;

/** HTML numeric character reference, decimal or hex, with or without the ";". */
const NUMERIC_REFERENCE = /&#(?:[xX]([0-9A-Fa-f]{1,6})|([0-9]{1,7}));?/g;
/** The HTML named references for characters that occur in URLs and ids, and "&amp;". */
const NAMED_REFERENCES: Readonly<Record<string, string>> = {
  amp: "&",
  nbsp: " ",
  quest: "?",
  hyphen: "-",
  dash: "-",
  ndash: "-",
  mdash: "-",
  minus: "-",
  sol: "/",
  colon: ":",
  equals: "=",
  num: "#",
  percnt: "%",
  period: ".",
  lowbar: "_",
  commat: "@",
  plus: "+",
};
const NAMED_REFERENCE =
  /&(amp|nbsp|quest|hyphen|dash|ndash|mdash|minus|sol|colon|equals|num|percnt|period|lowbar|commat|plus);/g;
/** Every space separator (Zs), including U+00A0, U+2007, U+202F and U+3000. */
const SPACE_LIKE = /\p{Zs}/gu;
/** Hyphens and dashes that stand in for "-": U+2010 to U+2015, U+2043, U+2212 and others. */
const HYPHEN_LIKE = /[\u2010-\u2015\u2043\u2212\u2E3A\u2E3B\uFE58\uFE63\uFF0D]/gu;
/** Each foldSpelling round decodes references, which only shortens the text; this is a guard. */
const MAX_FOLD_ROUNDS = 8;

/** A run of percent escapes, such as "%E2%80%90". */
const PERCENT_RUN = /(?:%[0-9A-Fa-f]{2})+/g;

/**
 * Percent-decodes each run of escapes that is valid UTF-8 ("%2D" to "-", "%E2%80%90" to
 * U+2010). In a run that is not valid UTF-8, only the escapes of ASCII bytes are decoded and
 * the rest stay as written.
 */
function decodePercentRuns(text: string): string {
  return text.replace(PERCENT_RUN, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run.replace(PERCENT_ESCAPE, (escape) => {
        const byte = Number.parseInt(escape.slice(1), 16);
        return byte < 0x80 ? String.fromCharCode(byte) : escape;
      });
    }
  });
}

/** Decodes HTML numeric and listed named references. Invalid code points stay as written. */
function decodeReferences(text: string): string {
  return text
    .replace(
      NUMERIC_REFERENCE,
      (reference, hex: string | undefined, decimal: string | undefined) => {
        const codePoint = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
        const valid =
          codePoint > 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff);
        return valid ? String.fromCodePoint(codePoint) : reference;
      },
    )
    .replace(NAMED_REFERENCE, (reference, name: string) => NAMED_REFERENCES[name] ?? reference);
}

/**
 * One spelling for the many ways merchant text can write the same secret (T-06 critic
 * re-check 3, LOW 1): decodes HTML numeric references ("&#45;", "&#x2d;") and the named
 * references listed above, percent-decodes (decodePercentRuns, so "%2D" and "%2d" become
 * "-" and "%E2%80%90" becomes U+2010 and then "-"), applies Unicode NFKC (so an NFD accented character, a fullwidth
 * letter and its ASCII form agree), turns every space separator such as U+00A0 into " " and
 * every hyphen or dash such as U+2010 into "-", writes each percent escape left undecoded in
 * uppercase hex, and drops hidden characters (dropHiddenCharacters). Repeats until the text
 * stops changing, so "&amp;#45;" and "%252D" become "-". The result is for matching; where
 * scrubString returns it, merchant text is still escaped by the sanitizer afterwards.
 */
export function foldSpelling(text: string): string {
  let current = text;
  for (let round = 0; round < MAX_FOLD_ROUNDS; round += 1) {
    const next = dropHiddenCharacters(
      decodePercentRuns(decodeReferences(current)).normalize("NFKC"),
    )
      .replace(SPACE_LIKE, " ")
      .replace(HYPHEN_LIKE, "-")
      .replace(PERCENT_ESCAPE, (escape) => escape.toUpperCase());
    if (next === current) return next;
    current = next;
  }
  return current;
}

/** A path segment or query value shorter than this is not registered: too likely a word. */
const MIN_URL_PART_LENGTH = 10;
/**
 * Query values registered per URL or id (T-06c critic finding 1). Later query values are
 * ignored, so one response cannot fill the registry.
 */
export const MAX_QUERY_VALUES = 32;

/**
 * Registers a buyer secret URL (continue_url), all or none (registerSecretValues): the URL
 * itself; origin plus pathname, without query and fragment; the last path segment and the
 * fragment as written when at least 10 characters long; and the first MAX_QUERY_VALUES
 * query values of at least 10 characters (queryValueSpellings). That is at most
 * 5 + 2 * 32 = 69 values. Other spellings (percent-encoded, HTML references, Unicode look-alikes)
 * are matched by foldSpelling at scrub time, not registered. A value that does not parse
 * as a URL is registered as is.
 */
export function registerUrlSecret(value: string): void {
  const url = URL.parse(value);
  if (url === null) {
    registerSecretValue(value);
    return;
  }
  const values = [value];
  if (url.pathname.length > 1) values.push(`${url.origin}${url.pathname}`);
  const segment = url.pathname
    .split("/")
    .filter((part) => part.length > 0)
    .at(-1);
  if (segment !== undefined && segment.length >= MIN_URL_PART_LENGTH) values.push(segment);
  const fragment = url.hash.slice(1);
  if (fragment.length >= MIN_URL_PART_LENGTH) values.push(fragment);
  registerSecretValues([...values, ...queryValueSpellings(url)]);
}

/**
 * The first MAX_QUERY_VALUES query values of at least 10 characters, each as written in the
 * URL text ("+" kept) and as URLSearchParams decodes it ("+" becomes a space).
 */
function queryValueSpellings(url: URL): string[] {
  const out: string[] = [];
  let taken = 0;
  for (const pair of url.search.slice(1).split("&")) {
    if (taken >= MAX_QUERY_VALUES) break;
    const equals = pair.indexOf("=");
    if (equals < 0) continue;
    const written = pair.slice(equals + 1);
    const decoded = new URLSearchParams(`v=${written}`).get("v") ?? written;
    if (written.length < MIN_URL_PART_LENGTH && decoded.length < MIN_URL_PART_LENGTH) continue;
    out.push(written, decoded);
    taken += 1;
  }
  return out;
}

/**
 * Registers a cart or checkout id such as "gid://shopify/Checkout/abc123?key=xyz789", all
 * or none: the whole id and its first MAX_QUERY_VALUES query values of at least 10
 * characters, so a "?key=" value that a merchant message repeats on its own is redacted
 * too (T-06 critic item 1). Called by parseCartId and parseCheckoutId.
 */
export function registerIdSecret(value: string): void {
  const url = URL.parse(value);
  registerSecretValues([value, ...(url === null ? [] : queryValueSpellings(url))]);
}

class RedactedValue implements Redacted<string> {
  readonly redacted = true;
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
    registerSecretValue(value);
  }

  reveal(): string {
    return this.#value;
  }

  toString(): "[redacted]" {
    return REDACTED;
  }

  toJSON(): "[redacted]" {
    return REDACTED;
  }

  [inspect.custom](): string {
    return REDACTED;
  }
}

/** True when the value is a Redacted value minted by core. */
export function isRedacted(value: unknown): boolean {
  return value instanceof RedactedValue;
}

/**
 * Wraps a string as a Redacted value registered with the log scrubber. Core's response
 * parser and test fakes brand it as ContinueUrl or CheckoutId.
 */
export function createRedacted(value: string): Redacted<string> {
  return new RedactedValue(value);
}

/**
 * Wraps a credential (client secret, signing key PEM) read from .env. The value is
 * registered with the log scrubber at once.
 */
export function createSecret(value: string): Secret {
  if (typeof value !== "string" || value.length === 0) {
    throw new UcpError("invalid_input", {
      message: "A secret must be a non-empty string.",
      hint: "Set the variable in .env.",
    });
  }
  return new RedactedValue(value) as unknown as Secret;
}

const SENSITIVE_KEYS = new Set([
  "authorization",
  "client_secret",
  "access_token",
  "continue_url",
  "shopify-buyer-ip",
  "signature",
]);

const QUERY_STRING = /(https?:\/\/[^\s?#"'<>]+)\?[^\s#"'<>]*/g;

/** Values longest first, without repeats. */
function longestFirst(values: Iterable<string>): readonly string[] {
  return [...new Set(values)].sort((a, b) => b.length - a.length);
}

/** Replaces every occurrence of each value, in the order given, with "[redacted]". */
function redactAll(input: string, values: readonly string[]): string {
  let out = input;
  for (const value of values) {
    if (out.includes(value)) out = out.split(value).join(REDACTED);
  }
  return out;
}

/**
 * Exact pass, then folded pass: redacts registered values in the text as written, longest
 * first (when one value is a prefix of another, replacing the short one first would leave
 * the rest of the long one). Then folds the result (foldSpelling) and matches it against the
 * folded registered values; when that finds a secret spelled another way, returns the folded
 * text with that secret redacted, otherwise the text keeps its own spelling.
 */
function scrubSpellings(input: string, raw: readonly string[], folded: readonly string[]): string {
  const out = redactAll(input, raw);
  const refolded = foldSpelling(out);
  const redacted = redactAll(refolded, folded);
  return redacted === refolded ? out : redacted;
}

/**
 * Redacts registered secret values and URL query strings inside one string. A secret written
 * in another spelling as a whole (an encoded or reference-spelled continue_url) is redacted
 * as a whole: the text is folded first and matched against the folded registered values, as
 * long as every registered value found in the text as written still appears, folded, in the
 * folded text. Otherwise, or when the folded text holds no secret, scrubSpellings runs on
 * the text as written. Either way the result passes scrubSpellings, so no registered value
 * survives in the exact or the folded spelling.
 */
export function scrubString(input: string): string {
  const raw = (rawLongestFirst ??= longestFirst(registered.keys()));
  const folded = (foldedLongestFirst ??= longestFirst(
    [...registered.values()].filter((value) => value.length >= MIN_REGISTERED_LENGTH),
  ));
  const foldedInput = foldSpelling(input);
  const whole = redactAll(foldedInput, folded);
  const rawKept = raw.every((value) => {
    if (!input.includes(value)) return true;
    const spelled = registered.get(value);
    return (
      spelled !== undefined &&
      spelled.length >= MIN_REGISTERED_LENGTH &&
      foldedInput.includes(spelled)
    );
  });
  const chosen = whole !== foldedInput && rawKept ? whole : input;
  return scrubSpellings(chosen, raw, folded).replace(QUERY_STRING, `$1?${REDACTED}`);
}

/**
 * Returns a copy of a log field value with Redacted values, sensitive keys, registered
 * secret strings and URL query strings redacted.
 */
export function scrubValue(value: unknown, depth = 0): unknown {
  if (isRedacted(value)) return REDACTED;
  if (typeof value === "string") return scrubString(value);
  if (typeof value !== "object" || value === null) return value;
  if (depth > 8) return REDACTED;
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    return items.map((item) => scrubValue(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? REDACTED : scrubValue(inner, depth + 1);
  }
  return out;
}

const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Wraps a Logger so every message and field passes the scrubber first. */
export function createScrubbingLogger(logger: Logger | undefined): Logger {
  const target = logger ?? silentLogger;
  const scrubFields = (
    fields: Readonly<Record<string, unknown>> | undefined,
  ): Readonly<Record<string, unknown>> | undefined => {
    if (fields === undefined) return undefined;
    const scrubbed = scrubValue(fields);
    return typeof scrubbed === "object" && scrubbed !== null ? { ...scrubbed } : undefined;
  };
  return {
    debug: (message, fields) => target.debug(scrubString(message), scrubFields(fields)),
    info: (message, fields) => target.info(scrubString(message), scrubFields(fields)),
    warn: (message, fields) => target.warn(scrubString(message), scrubFields(fields)),
    error: (message, fields) => target.error(scrubString(message), scrubFields(fields)),
  };
}
