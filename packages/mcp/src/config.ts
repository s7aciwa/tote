/**
 * Configuration of `tote-mcp`, read from the environment after .env is loaded. The rules
 * are the CLI's (`tote ask`, packages/cli/src/config.ts) because the MCP server runs the
 * same tools for the same buyer; @tote/mcp may not import @tote/cli (ADR-001 decision 1).
 */
import { parseArgs } from "node:util";
import {
  parseBuyerIp,
  parseSecret,
  type AnonymousAuth,
  type BuyerIpSource,
  type Result,
  type TokenAuth,
} from "@tote/core";

/** Where the README explains each variable and flag. Named in every configuration error. */
export const CONFIG_DOCS = "packages/mcp/README.md (section Configuration)";

/** Environment variables as read from process.env after .env is loaded. */
export type Env = Readonly<Record<string, string | undefined>>;

/** A missing or invalid variable or flag. message never echoes a value. */
export interface ConfigError {
  readonly message: string;
  readonly hint: string;
}

/** What `tote-mcp` runs with. */
export interface McpConfig {
  readonly auth: AnonymousAuth | TokenAuth;
  /** Value of TOTE_AGENT_PROFILE_URL. Core checks that it is a plain https URL. */
  readonly agentProfileUrl: string;
  readonly buyerIp: BuyerIpSource;
}

/** Parsed command line of `tote-mcp`. */
export type McpCommand =
  | { readonly kind: "help" }
  | { readonly kind: "stdio" }
  | { readonly kind: "http"; readonly host: "127.0.0.1" | "::1"; readonly port: number };

/** Usage text for --help and for flag errors. */
export const USAGE = `Usage: tote-mcp [--http --port N [--host 127.0.0.1|::1]]

Serves the Tote tools (search, get_product, compare, build_cart, start_checkout) to an MCP
host. Without flags it speaks MCP over stdio.

  --http          Serve Streamable HTTP at http://127.0.0.1:N/mcp instead of stdio
  --port N        Port for --http, 1 to 65535 (required with --http)
  --host H        127.0.0.1 (default) or ::1; no other address is accepted
  -h, --help      Show this help

Configuration comes from .env, see ${CONFIG_DOCS}.
`;

function flagError(message: string): Result<McpCommand, ConfigError> {
  return { ok: false, error: { message, hint: "Run tote-mcp --help." } };
}

/** Parses the command line. Unknown flags and positionals are errors. */
export function parseCommand(argv: readonly string[]): Result<McpCommand, ConfigError> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        http: { type: "boolean" },
        port: { type: "string" },
        host: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch {
    return flagError("Unknown flag or missing flag value.");
  }
  if (values.help === true) return { ok: true, value: { kind: "help" } };
  if (values.http !== true) {
    if (values.port !== undefined || values.host !== undefined) {
      return flagError("--port and --host need --http.");
    }
    return { ok: true, value: { kind: "stdio" } };
  }
  if (values.port === undefined) return flagError("--http needs --port N.");
  if (!/^[0-9]{1,5}$/.test(values.port)) return flagError("--port must be 1 to 65535.");
  const port = Number(values.port);
  if (port < 1 || port > 65535) return flagError("--port must be 1 to 65535.");
  const host = values.host ?? "127.0.0.1";
  if (host !== "127.0.0.1" && host !== "::1") {
    return flagError("--host must be 127.0.0.1 or ::1. The server never binds to other addresses.");
  }
  return { ok: true, value: { kind: "http", host, port } };
}

/** A variable's value, or undefined when it is unset or only whitespace. */
function read(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

function missing(name: string, why: string): Result<McpConfig, ConfigError> {
  return {
    ok: false,
    error: {
      message: `${name} is not set. ${why}`,
      hint: `Add ${name}=... to .env at the repo root or the current directory. See ${CONFIG_DOCS}.`,
    },
  };
}

/**
 * Reads the configuration (ADR-001 decisions 3 and 7). TOTE_AGENT_PROFILE_URL is required.
 * SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET select the Token tier; with neither the tier
 * is Anonymous. At the Token tier TOTE_BUYER_IP is required, because Shopify needs the
 * Shopify-Buyer-IP header on every cart and checkout call to a shop. The buyer IP is the
 * only BuyerIpSource the server has: "configured" from TOTE_BUYER_IP, else "none".
 */
export function readConfig(env: Env): Result<McpConfig, ConfigError> {
  const agentProfileUrl = read(env, "TOTE_AGENT_PROFILE_URL");
  if (agentProfileUrl === undefined) {
    return missing(
      "TOTE_AGENT_PROFILE_URL",
      "Every UCP call, search included, sends the Tote agent profile URL.",
    );
  }
  const clientId = read(env, "SHOPIFY_CLIENT_ID");
  const clientSecret = read(env, "SHOPIFY_CLIENT_SECRET");
  let auth: AnonymousAuth | TokenAuth = { tier: "anonymous" };
  if (clientId !== undefined || clientSecret !== undefined) {
    if (clientId === undefined) {
      return missing("SHOPIFY_CLIENT_ID", "SHOPIFY_CLIENT_SECRET is set without it.");
    }
    if (clientSecret === undefined) {
      return missing("SHOPIFY_CLIENT_SECRET", "SHOPIFY_CLIENT_ID is set without it.");
    }
    const secret = parseSecret(clientSecret);
    if (!secret.ok) {
      return {
        ok: false,
        error: { message: "SHOPIFY_CLIENT_SECRET is invalid.", hint: secret.error.hint },
      };
    }
    auth = { tier: "token", clientId, clientSecret: secret.value };
  }
  const rawIp = read(env, "TOTE_BUYER_IP");
  if (rawIp === undefined) {
    if (auth.tier === "token") {
      return missing(
        "TOTE_BUYER_IP",
        "With Shopify credentials set, cart and checkout calls send your public IP address to the shop (Shopify-Buyer-IP), and there is no default.",
      );
    }
    return { ok: true, value: { auth, agentProfileUrl, buyerIp: { kind: "none" } } };
  }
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
  return {
    ok: true,
    value: { auth, agentProfileUrl, buyerIp: { kind: "configured", ip: ip.value } },
  };
}
