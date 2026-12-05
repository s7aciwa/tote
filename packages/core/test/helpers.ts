import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Clock } from "../src/clock.js";
import { createClient } from "../src/client.js";
import type { TokenFetcher } from "../src/auth.js";
import type {
  FixtureTransport,
  HttpTransport,
  Logger,
  UcpClient,
  UcpRequest,
  UcpResponse,
} from "../src/index.js";
import { LimiterRegistry } from "../src/limiter.js";
import { parseShopDomain } from "../src/parsers.js";
import { createSecret } from "../src/redacted.js";
import { createFixtureTransport } from "../src/transport.js";

/** Profile URL used in tests. Never Shopify's example URL and never a real Tote profile. */
export const TEST_PROFILE = "https://profile.example.invalid/ucp";

/** Fake clock: sleep advances time at once and records the delay. */
export class FakeClock implements Clock {
  time = 1_800_000_000_000;
  readonly sleeps: number[] = [];

  now(): number {
    return this.time;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) return Promise.reject(new Error("aborted"));
    this.sleeps.push(ms);
    this.time += ms;
    return Promise.resolve();
  }
}

/** Reads a property of an unknown value. */
export function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Reflect.get(value, key);
}

/** Reads a nested property path of an unknown value. */
export function path(value: unknown, ...keys: string[]): unknown {
  return keys.reduce<unknown>((current, key) => field(current, key), value);
}

const FIXTURES = join(import.meta.dirname, "fixtures");

/** Parses a fixture file. Its contents stay unknown. */
export function loadFixture(relative: string): unknown {
  const parsed: unknown = JSON.parse(readFileSync(join(FIXTURES, relative), "utf8"));
  return parsed;
}

/** Every fixture file, relative to test/fixtures. */
export function listFixtures(): string[] {
  return readdirSync(FIXTURES, { recursive: true, encoding: "utf8" }).filter((name) =>
    name.endsWith(".json"),
  );
}

/** The recorded response of a fixture as a UcpResponse. */
export function fixtureResponse(relative: string): UcpResponse {
  const response = field(loadFixture(relative), "response");
  const status = field(response, "status");
  const headers: Record<string, string> = {};
  const rawHeaders = field(response, "headers");
  if (typeof rawHeaders === "object" && rawHeaders !== null) {
    for (const [name, value] of Object.entries(rawHeaders)) {
      if (typeof value === "string") headers[name] = value;
    }
  }
  return {
    status: typeof status === "number" ? status : 0,
    headers,
    body: field(response, "body"),
  };
}

/** A JSON-RPC 2.0 success body with the given structuredContent. */
export function rpcResult(structuredContent: unknown): UcpResponse {
  return {
    status: 200,
    headers: {},
    body: { jsonrpc: "2.0", id: 1, result: { structuredContent } },
  };
}

/** A fixture transport that answers from a queue and records requests. */
export function scriptedTransport(responses: readonly (UcpResponse | Error)[]): {
  transport: FixtureTransport;
  requests: UcpRequest[];
} {
  const requests: UcpRequest[] = [];
  let index = 0;
  const transport = createFixtureTransport((request) => {
    requests.push(request);
    const next = responses[Math.min(index, responses.length - 1)];
    index += 1;
    if (next === undefined) throw new Error("no scripted response");
    if (next instanceof Error) throw next;
    return next;
  });
  return { transport, requests };
}

/** An offline client over a scripted transport, with a fake clock and its own limiters. */
export function offlineClient(
  responses: readonly (UcpResponse | Error)[],
  options: { profile?: string | undefined; clock?: FakeClock } = {},
): { client: UcpClient; requests: UcpRequest[]; clock: FakeClock } {
  const { transport, requests } = scriptedTransport(responses);
  const clock = options.clock ?? new FakeClock();
  const profile = "profile" in options ? options.profile : TEST_PROFILE;
  const client = createClient(
    {
      auth: { tier: "anonymous" },
      endpointPolicy: { mode: "offline" },
      transport,
      ...(profile !== undefined ? { agentProfileUrl: profile } : {}),
    },
    { clock, random: () => 0.5, limiters: new LimiterRegistry() },
  );
  return { client, requests, clock };
}

/** An unsigned JWT that expires far in the future. */
function jwt(): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "ES256" })}.${part({ exp: 4_000_000_000 })}.c2ln`;
}

const tokenFetcher: TokenFetcher = () =>
  Promise.resolve({ status: 200, body: { access_token: jwt() } });

/**
 * A Token-tier client over a stand-in network transport that never touches the network. It is
 * allowed the shops shop.example.com and other.example.com.
 */
export function tokenClient(
  responses: readonly (UcpResponse | Error | (() => Promise<UcpResponse>))[],
  logger?: Logger,
): { client: UcpClient; requests: UcpRequest[]; clock: FakeClock } {
  const requests: UcpRequest[] = [];
  const clock = new FakeClock();
  const transport: HttpTransport = {
    kind: "http",
    send: (request) => {
      requests.push(request);
      const next = responses[Math.min(requests.length - 1, responses.length - 1)];
      if (next === undefined) return Promise.reject(new Error("none"));
      if (next instanceof Error) return Promise.reject(next);
      if (typeof next === "function") return next();
      return Promise.resolve(next);
    },
  };
  const client = createClient(
    {
      auth: { tier: "token", clientId: "client-id-1", clientSecret: createSecret("secret-t04-1") },
      endpointPolicy: {
        mode: "discovered",
        extraShops: [parseShopDomain("shop.example.com"), parseShopDomain("other.example.com")],
      },
      transport,
      agentProfileUrl: TEST_PROFILE,
      ...(logger !== undefined ? { logger } : {}),
    },
    { clock, random: () => 0.5, tokenFetcher, limiters: new LimiterRegistry() },
  );
  return { client, requests, clock };
}

/** The rejection of a promise, or undefined when it resolves. */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error;
  }
}

/** The error a function throws, or undefined. */
export function thrown(fn: () => unknown): unknown {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error;
  }
}
