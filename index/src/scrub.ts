/**
 * Removes buyer secrets from text that is about to be published: continue_url values,
 * handoff ids, authorization material, and caller-supplied secret strings (keys, a buyer
 * IP, environment values). The outcome name "handoff_ready" is not a handoff id and is
 * left as written. A handoff id is `handoff_` plus at least 16 id characters, which is
 * how core mints one (16 random bytes, base64url).
 */
import { IndexError } from "./errors.js";
import { SANITIZED_CONTINUE_URL } from "./wire.js";

/** Shortest secret this module will substitute. Shorter strings are ordinary words. */
const MIN_SECRET_LENGTH = 6;

/**
 * Environment names whose values are secrets. Matched against the variable name, never
 * printed. Values shorter than 8 characters are skipped so a short flag cannot eat
 * ordinary text.
 */
const SECRET_ENV_NAME = /(?:KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|AUTHORIZATION|COOKIE|BUYER_IP)/i;

/** A minted handoff id. Deliberately longer than the outcome name "handoff_ready". */
const HANDOFF_ID = /handoff_[A-Za-z0-9_-]{16,}/g;

/** An http(s) URL that carries the continue_url path or the field name. */
const CONTINUE_URL_VALUE = /https?:\/\/[^\s"]*continue[^\s"]*/gi;

/** The field name in either spelling. */
const CONTINUE_URL_FIELD = /continue_?url/gi;

/** An Authorization or API-key header assignment. */
const AUTH_HEADER = /(?:authorization|x-api-key|api-key)\s*[:=]\s*[^,\s"}]+/gi;

/** A bearer token. The token must be at least 8 characters so the word alone stays. */
const BEARER = /bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;

/** A `key` query parameter. */
const KEY_PARAM = /([?&]key=)[^&\s"}]+/gi;

/** Values of secret-named environment variables, longest first, each at least 8 characters. */
export function secretsFromEnv(env: Readonly<Record<string, string | undefined>>): string[] {
  const values: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || value.length < 8 || !SECRET_ENV_NAME.test(name)) continue;
    values.push(value);
  }
  return values;
}

/**
 * Returns text with secrets replaced by "[redacted]". `secrets` are matched literally,
 * longest first, and only when they are at least 6 characters.
 */
export function scrubText(text: string, secrets: readonly string[]): string {
  const literal = [...new Set(secrets.filter((secret) => secret.length >= MIN_SECRET_LENGTH))].sort(
    (left, right) => right.length - left.length,
  );
  let out = text;
  for (const secret of literal) {
    if (out.includes(secret)) out = out.split(secret).join("[redacted]");
  }
  out = out.split(SANITIZED_CONTINUE_URL).join("[redacted]");
  return out
    .replace(CONTINUE_URL_VALUE, "[redacted]")
    .replace(CONTINUE_URL_FIELD, "[redacted]")
    .replace(HANDOFF_ID, "[redacted]")
    .replace(BEARER, "[redacted]")
    .replace(AUTH_HEADER, "[redacted]")
    .replace(KEY_PARAM, "$1[redacted]");
}

/**
 * Scrubs a JSON value and parses it back. Throws when the value cannot be serialized or
 * the scrubbed text is no longer JSON, which means a secret broke the encoding.
 */
export function scrubJson(value: unknown, secrets: readonly string[]): unknown {
  const text = JSON.stringify(value);
  if (text === undefined) {
    throw new IndexError("invalid_data", "A value could not be serialized before scrubbing.");
  }
  try {
    const parsed: unknown = JSON.parse(scrubText(text, secrets));
    return parsed;
  } catch (error) {
    if (error instanceof IndexError) throw error;
    throw new IndexError("unsafe_output", "Scrubbing produced text that is not JSON.");
  }
}
