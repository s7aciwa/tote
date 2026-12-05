import { UcpError } from "./errors.js";
import type {
  EndpointPolicy,
  RetryPolicy,
  ShopDomain,
  TimeoutPolicy,
  Transport,
  UcpClientConfig,
  UcpEndpoint,
} from "./index.js";
import { isRecord } from "./json.js";
import { parseShopDomain } from "./parsers.js";
import { DEFAULT_RETRY_POLICY, DEFAULT_TIMEOUT_POLICY } from "./retry.js";

function configError(message: string, hint: string): UcpError {
  return new UcpError("config", { message, hint });
}

function parseShops(value: unknown, name: string): ShopDomain[] {
  if (!Array.isArray(value))
    throw configError(`${name} is not an array.`, `Pass ${name} as a list of shop hostnames.`);
  const list: unknown[] = value;
  return list.map((shop) => {
    try {
      return parseShopDomain(shop);
    } catch {
      throw configError(
        `${name} contains a value that is not a shop hostname.`,
        'Use hostnames such as "example.myshopify.com".',
      );
    }
  });
}

/** Runtime form of the endpoint policy, with every shop re-parsed. */
export type CheckedPolicy =
  | { readonly mode: "discovered"; readonly extraShops: ReadonlySet<string> }
  | {
      readonly mode: "allowlist";
      readonly shops: ReadonlySet<string>;
      readonly allowGlobalCatalog: boolean;
    }
  | { readonly mode: "offline" };

function checkPolicy(policy: EndpointPolicy): CheckedPolicy {
  if (!isRecord(policy))
    throw configError("endpointPolicy is missing.", "Pass an endpoint policy.");
  switch (policy.mode) {
    case "discovered":
      return {
        mode: "discovered",
        extraShops: new Set(
          policy.extraShops === undefined ? [] : parseShops(policy.extraShops, "extraShops"),
        ),
      };
    case "allowlist":
      if (typeof policy.allowGlobalCatalog !== "boolean") {
        throw configError(
          "allowGlobalCatalog is not a boolean.",
          "Set allowGlobalCatalog to true or false.",
        );
      }
      return {
        mode: "allowlist",
        shops: new Set(parseShops(policy.shops, "shops")),
        allowGlobalCatalog: policy.allowGlobalCatalog,
      };
    case "offline":
      return { mode: "offline" };
    default:
      throw configError("endpointPolicy.mode is unknown.", "Use discovered, allowlist or offline.");
  }
}

function checkAgentProfileUrl(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const hint = "Set TOTE_AGENT_PROFILE_URL to an https URL without credentials.";
  if (typeof value !== "string") throw configError("agentProfileUrl is not a string.", hint);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw configError("agentProfileUrl is not a URL.", hint);
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    throw configError("agentProfileUrl is not a plain https URL.", hint);
  }
  return url.href;
}

function positiveInteger(value: unknown, fallback: number, name: string, min: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
    throw configError(
      `${name} is not an integer of at least ${String(min)}.`,
      `Fix ${name} or leave it unset.`,
    );
  }
  return value;
}

/** The validated, normalized client config. */
export interface CheckedConfig {
  readonly policy: CheckedPolicy;
  readonly agentProfileUrl: string | undefined;
  readonly retry: RetryPolicy;
  readonly timeouts: TimeoutPolicy;
  readonly transport: Transport | undefined;
}

/**
 * Checks the rules of ADR-001 decision 9 at runtime, for configs built from untyped input:
 * Signed only with a non-empty allowlist and no Global Catalog; offline only with Anonymous
 * auth and a fixture transport; a fixture transport only with the offline policy.
 */
export function checkClientConfig(config: UcpClientConfig): CheckedConfig {
  if (!isRecord(config) || !isRecord(config.auth)) {
    throw configError("The client config or its auth is missing.", "Pass auth and endpointPolicy.");
  }
  const policy = checkPolicy(config.endpointPolicy);
  const tier: unknown = config.auth.tier;
  const transport: unknown = config.transport;
  if (transport !== undefined) {
    if (!isRecord(transport) || typeof transport["send"] !== "function") {
      throw configError("transport has no send function.", "Pass a transport built by core.");
    }
    if (transport["kind"] !== "http" && transport["kind"] !== "fixture") {
      throw configError(
        "transport.kind is not http or fixture.",
        "Pass a transport built by core.",
      );
    }
  }
  const transportKind = isRecord(transport) ? transport["kind"] : undefined;
  if (tier === "signed") {
    if (policy.mode !== "allowlist" || policy.allowGlobalCatalog || policy.shops.size === 0) {
      throw configError(
        "A Signed client needs an allowlist policy with at least one shop and no Global Catalog.",
        "Signed is for the Index dev-stores mode only (ADR-001 decision 9).",
      );
    }
  }
  if (policy.mode === "offline") {
    if (tier !== "anonymous") {
      throw configError(
        "An offline client must use Anonymous auth.",
        "Remove credentials from offline configs.",
      );
    }
    if (transportKind !== "fixture") {
      throw configError(
        "An offline client needs a fixture transport.",
        "Pass createFixtureTransport(...).",
      );
    }
  } else if (transportKind === "fixture") {
    throw configError(
      "A fixture transport is allowed only with the offline policy.",
      'Use endpointPolicy { mode: "offline" }.',
    );
  }
  const retry = isRecord(config.retry) ? config.retry : {};
  const timeouts = isRecord(config.timeouts) ? config.timeouts : {};
  return {
    policy,
    agentProfileUrl: checkAgentProfileUrl(config.agentProfileUrl),
    retry: {
      maxAttempts: positiveInteger(
        retry["maxAttempts"],
        DEFAULT_RETRY_POLICY.maxAttempts,
        "retry.maxAttempts",
        1,
      ),
      baseDelayMs: positiveInteger(
        retry["baseDelayMs"],
        DEFAULT_RETRY_POLICY.baseDelayMs,
        "retry.baseDelayMs",
        0,
      ),
      maxDelayMs: positiveInteger(
        retry["maxDelayMs"],
        DEFAULT_RETRY_POLICY.maxDelayMs,
        "retry.maxDelayMs",
        0,
      ),
      maxRetryAfterMs: positiveInteger(
        retry["maxRetryAfterMs"],
        DEFAULT_RETRY_POLICY.maxRetryAfterMs,
        "retry.maxRetryAfterMs",
        0,
      ),
    },
    timeouts: {
      attemptMs: positiveInteger(
        timeouts["attemptMs"],
        DEFAULT_TIMEOUT_POLICY.attemptMs,
        "timeouts.attemptMs",
        1,
      ),
      totalMs: positiveInteger(
        timeouts["totalMs"],
        DEFAULT_TIMEOUT_POLICY.totalMs,
        "timeouts.totalMs",
        1,
      ),
    },
    transport: transport === undefined ? undefined : config.transport,
  };
}

/**
 * Enforces the endpoint policy before any I/O. discoveredShops holds shops core itself set
 * as Variant.shop in an earlier response of this client.
 */
export function checkEndpointAllowed(
  policy: CheckedPolicy,
  endpoint: UcpEndpoint,
  discoveredShops: ReadonlySet<string>,
): void {
  if (policy.mode === "offline") return;
  if (endpoint.kind === "global-catalog") {
    if (policy.mode === "discovered" || policy.allowGlobalCatalog) return;
  } else if (policy.mode === "discovered") {
    if (policy.extraShops.has(endpoint.shop) || discoveredShops.has(endpoint.shop)) return;
  } else if (policy.shops.has(endpoint.shop)) {
    return;
  }
  throw new UcpError("endpoint_not_allowed");
}
