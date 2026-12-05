import {
  parseBuyerIp,
  parseCountryCode,
  parseSecret,
  type AnonymousAuth,
  type BuyerContext,
  type CountryCode,
  type Result,
  type TokenAuth,
} from "@tote/core";

/** Where the README explains each variable. Named in every configuration error. */
export const CONFIG_DOCS = "packages/cli/README.md (section Configuration)";

/** Environment variables as read from process.env after .env is loaded. */
export type Env = Readonly<Record<string, string | undefined>>;

/** Configuration of `tote search`, parsed from the environment. */
export interface SearchConfig {
  readonly auth: AnonymousAuth | TokenAuth;
  /** Value of TOTE_AGENT_PROFILE_URL. Core checks that it is a plain https URL. */
  readonly agentProfileUrl: string;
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
export function readSearchConfig(env: Env): Result<SearchConfig, ConfigError> {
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

/** Configuration of `tote ask`: the search configuration plus the model and the buyer. */
export interface AskConfig extends SearchConfig {
  /** Model id in "provider:model" form, from --model or TOTE_MODEL. */
  readonly modelId: string;
  /** Where modelId came from, for error messages. */
  readonly modelSource: "--model" | "TOTE_MODEL";
  /** The buyer's public IP, from --buyer-ip or TOTE_BUYER_IP. Absent only at the Anonymous tier. */
  readonly buyer?: BuyerContext;
  /** The delivery country, from --ships-to or TOTE_SHIPS_TO. Adds a ship_to constraint. */
  readonly shipTo?: CountryCode;
}

/** Flags of `tote ask` that override the environment. */
export interface AskOverrides {
  readonly model?: string;
  readonly buyerIp?: string;
  readonly shipsTo?: string;
}

/**
 * Reads the `tote ask` configuration (ADR-001 decisions 3 and 7). Adds to readSearchConfig:
 * the model id (--model, else TOTE_MODEL, required), the buyer IP (--buyer-ip, else
 * TOTE_BUYER_IP) and the delivery country (--ships-to, else TOTE_SHIPS_TO, optional). The Token tier needs the buyer IP, because Shopify requires the
 * Shopify-Buyer-IP header on every cart and checkout call to a shop. The IP goes through
 * core's parser, which refuses loopback, private, link-local and unspecified addresses.
 * Errors name the variable or flag and never echo the value.
 */
export function readAskConfig(env: Env, overrides: AskOverrides): Result<AskConfig, ConfigError> {
  const search = readSearchConfig(env);
  if (!search.ok) return search;

  const flagModel = overrides.model?.trim();
  const modelSource = flagModel !== undefined ? "--model" : "TOTE_MODEL";
  const modelId = flagModel ?? read(env, "TOTE_MODEL");
  if (modelId === undefined || modelId === "") {
    if (flagModel !== undefined) {
      return {
        ok: false,
        error: {
          message: "--model is empty.",
          hint: "Pass provider:model, for example --model anthropic:claude-sonnet-5-5.",
        },
      };
    }
    return {
      ok: false,
      error: missing("TOTE_MODEL", "tote ask needs a model in provider:model form."),
    };
  }

  const ipSource = overrides.buyerIp !== undefined ? "--buyer-ip" : "TOTE_BUYER_IP";
  const rawIp = overrides.buyerIp?.trim() ?? read(env, "TOTE_BUYER_IP");
  let buyer: BuyerContext | undefined;
  if (rawIp !== undefined) {
    const ip = parseBuyerIp(rawIp);
    if (!ip.ok) {
      return {
        ok: false,
        error: {
          message: `${ipSource} is not a public IP address.`,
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
  const shipSource = overrides.shipsTo !== undefined ? "--ships-to" : "TOTE_SHIPS_TO";
  const rawShip = overrides.shipsTo?.trim() ?? read(env, "TOTE_SHIPS_TO");
  let shipTo: CountryCode | undefined;
  if (rawShip !== undefined) {
    const country = parseCountryCode(rawShip.toUpperCase());
    if (!country.ok) {
      return {
        ok: false,
        error: {
          message: `${shipSource} is not an ISO 3166-1 alpha-2 country code.`,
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
      modelSource,
      ...(buyer !== undefined ? { buyer } : {}),
      ...(shipTo !== undefined ? { shipTo } : {}),
    },
  };
}
