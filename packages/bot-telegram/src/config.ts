import {
  parseBuyerIp,
  parseCountryCode,
  parseSecret,
  type AnonymousAuth,
  type BuyerContext,
  type CountryCode,
  type Result,
  type Secret,
  type TokenAuth,
} from "@tote/core";

/** Where the README explains each variable. Named in every configuration error. */
export const CONFIG_DOCS = "packages/bot-telegram/README.md (section Configuration)";

/** Environment variables as read from process.env after .env is loaded. */
export type Env = Readonly<Record<string, string | undefined>>;

/** Configuration shared with `tote ask`: profile, auth, model and buyer. */
export interface AskConfig {
  readonly auth: AnonymousAuth | TokenAuth;
  /** Value of TOTE_AGENT_PROFILE_URL. Core checks that it is a plain https URL. */
  readonly agentProfileUrl: string;
  /** Model id in "provider:model" form, from TOTE_MODEL. */
  readonly modelId: string;
  /** Where modelId came from, for error messages. */
  readonly modelSource: "TOTE_MODEL";
  /** The owner's public IP, from TOTE_BUYER_IP. Absent only at the Anonymous tier. */
  readonly buyer?: BuyerContext;
  /** The delivery country, from TOTE_SHIPS_TO. Adds a ship_to constraint. */
  readonly shipTo?: CountryCode;
}

/** Telegram process configuration: the ask configuration plus the bot token and chat. */
export interface BotConfig extends AskConfig {
  /** TELEGRAM_BOT_TOKEN, already a core Secret. Never print it. */
  readonly token: Secret;
  /** TELEGRAM_CHAT_ID. The only chat the bot replies to. */
  readonly chatId: string;
}

/** A missing or invalid variable. message names the variable and never echoes its value. */
export interface ConfigError {
  readonly message: string;
  readonly hint: string;
}

/** A variable's value, or undefined when it is unset or only whitespace. */
function read(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

function missing(name: string, why: string): ConfigError {
  return {
    message: `${name} is not set. ${why}`,
    hint: `Add ${name}=... to .env at the repo root or the current directory. See ${CONFIG_DOCS}.`,
  };
}

/**
 * Reads the search configuration (ADR-001 decisions 3 and 7). TOTE_AGENT_PROFILE_URL is
 * required. SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET select the Token tier; with
 * neither set the tier is Anonymous, and core logs its production warning on the first
 * call. One without the other is an error. The secret becomes a core Secret at once.
 */
function readSearchConfig(
  env: Env,
): Result<Pick<AskConfig, "auth" | "agentProfileUrl">, ConfigError> {
  const agentProfileUrl = read(env, "TOTE_AGENT_PROFILE_URL");
  if (agentProfileUrl === undefined) {
    return {
      ok: false,
      error: missing(
        "TOTE_AGENT_PROFILE_URL",
        "Every UCP call, search included, sends the Tote agent profile URL.",
      ),
    };
  }
  const clientId = read(env, "SHOPIFY_CLIENT_ID");
  const clientSecret = read(env, "SHOPIFY_CLIENT_SECRET");
  if (clientId === undefined && clientSecret === undefined) {
    return { ok: true, value: { auth: { tier: "anonymous" }, agentProfileUrl } };
  }
  if (clientId === undefined) {
    return {
      ok: false,
      error: missing("SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET is set without it."),
    };
  }
  if (clientSecret === undefined) {
    return {
      ok: false,
      error: missing("SHOPIFY_CLIENT_SECRET", "SHOPIFY_CLIENT_ID is set without it."),
    };
  }
  const secret = parseSecret(clientSecret);
  if (!secret.ok) {
    return {
      ok: false,
      error: { message: "SHOPIFY_CLIENT_SECRET is invalid.", hint: secret.error.hint },
    };
  }
  return {
    ok: true,
    value: { auth: { tier: "token", clientId, clientSecret: secret.value }, agentProfileUrl },
  };
}

/**
 * Reads the same variables as `tote ask` (ADR-001 decisions 3 and 7), without CLI flags.
 * The model id is TOTE_MODEL (required). The buyer IP is TOTE_BUYER_IP, required at the
 * Token tier, and the delivery country is TOTE_SHIPS_TO (optional). The IP goes through
 * core's parser, which refuses loopback, private, link-local and unspecified addresses.
 * Errors name the variable and never echo the value.
 */
function readAskConfig(env: Env): Result<AskConfig, ConfigError> {
  const search = readSearchConfig(env);
  if (!search.ok) return search;

  const modelId = read(env, "TOTE_MODEL");
  if (modelId === undefined) {
    return {
      ok: false,
      error: missing("TOTE_MODEL", "The bot needs a model in provider:model form."),
    };
  }

  const rawIp = read(env, "TOTE_BUYER_IP");
  let buyer: BuyerContext | undefined;
  if (rawIp !== undefined) {
    const ip = parseBuyerIp(rawIp);
    if (!ip.ok) {
      return {
        ok: false,
        error: {
          message: "TOTE_BUYER_IP is not a public IP address.",
          hint: `Set it to your own public IPv4 or IPv6 address. Loopback, private and link-local addresses are refused. See ${CONFIG_DOCS}.`,
        },
      };
    }
    buyer = { ip: ip.value };
  } else if (search.value.auth.tier === "token") {
    return {
      ok: false,
      error: missing(
        "TOTE_BUYER_IP",
        "With Shopify credentials set, cart and checkout calls send your public IP address to the shop (Shopify-Buyer-IP), and there is no default.",
      ),
    };
  }

  const rawShip = read(env, "TOTE_SHIPS_TO");
  let shipTo: CountryCode | undefined;
  if (rawShip !== undefined) {
    const country = parseCountryCode(rawShip.toUpperCase());
    if (!country.ok) {
      return {
        ok: false,
        error: {
          message: "TOTE_SHIPS_TO is not an ISO 3166-1 alpha-2 country code.",
          hint: `Use two letters, for example PL or DE. See ${CONFIG_DOCS}.`,
        },
      };
    }
    shipTo = country.value;
  }

  return {
    ok: true,
    value: {
      ...search.value,
      modelId,
      modelSource: "TOTE_MODEL",
      ...(buyer !== undefined ? { buyer } : {}),
      ...(shipTo !== undefined ? { shipTo } : {}),
    },
  };
}

/**
 * Telegram chat id: optional minus, then digits, no leading zero. Private user ids and
 * the negative ids Telegram assigns to groups both match. At most 19 digits, so the value
 * is what a JSON number can round-trip exactly.
 */
const CHAT_ID = /^-?(0|[1-9]\d{0,18})$/;

/**
 * Reads the bot configuration. Adds TELEGRAM_BOT_TOKEN (core parseSecret) and
 * TELEGRAM_CHAT_ID to the ask configuration. The token is never copied into the error.
 */
export function readBotConfig(env: Env): Result<BotConfig, ConfigError> {
  const ask = readAskConfig(env);
  if (!ask.ok) return ask;

  const rawToken = read(env, "TELEGRAM_BOT_TOKEN");
  if (rawToken === undefined) {
    return {
      ok: false,
      error: missing("TELEGRAM_BOT_TOKEN", "Long polling authenticates to Telegram with it."),
    };
  }
  const token = parseSecret(rawToken);
  if (!token.ok) {
    return {
      ok: false,
      error: { message: "TELEGRAM_BOT_TOKEN is invalid.", hint: token.error.hint },
    };
  }

  const chatId = read(env, "TELEGRAM_CHAT_ID");
  if (chatId === undefined) {
    return {
      ok: false,
      error: missing(
        "TELEGRAM_CHAT_ID",
        "The bot replies only in this chat. Use your private chat id.",
      ),
    };
  }
  if (!CHAT_ID.test(chatId)) {
    return {
      ok: false,
      error: {
        message: "TELEGRAM_CHAT_ID is not a Telegram chat id.",
        hint: `Use the private chat id Telegram shows for you, digits only, with a leading minus for a group. See ${CONFIG_DOCS}.`,
      },
    };
  }

  return { ok: true, value: { ...ask.value, token: token.value, chatId } };
}
