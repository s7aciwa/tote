import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { TokenEndpointResponse, TokenFetcher } from "../src/auth.js";
import { createAuthProvider, readJwtExpSeconds } from "../src/auth.js";
import { createClient } from "../src/client.js";
import type { HttpTransport, Logger, UcpRequest, UcpResponse } from "../src/index.js";
import { LimiterRegistry } from "../src/limiter.js";
import { parseBuyerIp, parseShopDomain } from "../src/parsers.js";
import { createSecret } from "../src/redacted.js";
import { FakeClock, TEST_PROFILE, field, rejection, rpcResult } from "./helpers.js";

const MINUTE = 60_000;

function jwt(payload: Record<string, unknown>): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "ES256" })}.${part(payload)}.c2ln`;
}

function tokenFetcher(
  tokens: readonly string[],
  status = 200,
): { fetcher: TokenFetcher; calls: number[] } {
  const calls: number[] = [];
  const fetcher: TokenFetcher = (credentials) => {
    calls.push(calls.length);
    expect(credentials.clientId).toBe("client-id-1");
    const token = tokens[Math.min(calls.length - 1, tokens.length - 1)];
    const response: TokenEndpointResponse = { status, body: { access_token: token } };
    return Promise.resolve(response);
  };
  return { fetcher, calls };
}

/** A stand-in for the network transport. It never touches the network. */
function fakeHttp(responses: readonly UcpResponse[]): {
  transport: HttpTransport;
  requests: UcpRequest[];
} {
  const requests: UcpRequest[] = [];
  return {
    requests,
    transport: {
      kind: "http",
      send: (request) => {
        requests.push(request);
        const next = responses[Math.min(requests.length - 1, responses.length - 1)];
        return next === undefined ? Promise.reject(new Error("none")) : Promise.resolve(next);
      },
    },
  };
}

const SHOP = parseShopDomain("example-running.myshopify.com");
const ok = rpcResult({ products: [] });

function tokenClient(
  responses: readonly UcpResponse[],
  fetcher: TokenFetcher,
  clock = new FakeClock(),
  logger?: Logger,
) {
  const { transport, requests } = fakeHttp(responses);
  const client = createClient(
    {
      auth: {
        tier: "token",
        clientId: "client-id-1",
        clientSecret: createSecret("client-secret-xyz-1"),
      },
      endpointPolicy: { mode: "discovered", extraShops: [SHOP] },
      transport,
      agentProfileUrl: TEST_PROFILE,
      ...(logger !== undefined ? { logger } : {}),
    },
    { clock, random: () => 0, tokenFetcher: fetcher, limiters: new LimiterRegistry() },
  );
  return { client, requests, clock };
}

describe("Token tier JWT (ADR-001 decision 3)", () => {
  it("reads exp from the JWT payload", () => {
    expect(readJwtExpSeconds(jwt({ exp: 1234, scopes: "x" }))).toBe(1234);
    expect(readJwtExpSeconds("opaque-token")).toBeUndefined();
    expect(readJwtExpSeconds("a.bm90IGpzb24.c")).toBeUndefined();
  });

  it("caches the token and refreshes when less than 10 minutes remain before exp", async () => {
    const clock = new FakeClock();
    const exp = Math.floor((clock.now() + 60 * MINUTE) / 1000);
    const first = jwt({ exp, n: 1 });
    const second = jwt({ exp: exp + 3600, n: 2 });
    const { fetcher, calls } = tokenFetcher([first, second]);
    const { client, requests } = tokenClient([ok], fetcher, clock);
    await client.searchCatalog({ query: "a" });
    clock.time += 49 * MINUTE;
    await client.searchCatalog({ query: "b" });
    expect(calls).toHaveLength(1);
    clock.time += 2 * MINUTE;
    await client.searchCatalog({ query: "c" });
    expect(calls).toHaveLength(2);
    expect(requests.map((r) => r.headers["authorization"])).toEqual([
      `Bearer ${first}`,
      `Bearer ${first}`,
      `Bearer ${second}`,
    ]);
  });

  it("refreshes 50 minutes after minting when exp is unreadable", async () => {
    const { fetcher, calls } = tokenFetcher(["opaque-token-1", "opaque-token-2"]);
    const { client, clock } = tokenClient([ok], fetcher);
    await client.searchCatalog({ query: "a" });
    clock.time += 49 * MINUTE;
    await client.searchCatalog({ query: "a" });
    expect(calls).toHaveLength(1);
    clock.time += 1 * MINUTE;
    await client.searchCatalog({ query: "a" });
    expect(calls).toHaveLength(2);
  });

  it("reuses a short-lived or clock-skewed token for at least 1 minute", async () => {
    const clock = new FakeClock();
    const shortLived = jwt({ exp: Math.floor((clock.now() + 5 * MINUTE) / 1000) });
    const { fetcher, calls } = tokenFetcher([shortLived, "opaque-token-2"]);
    const { client } = tokenClient([ok], fetcher, clock);
    await client.searchCatalog({ query: "a" });
    clock.time += 30_000;
    await client.searchCatalog({ query: "b" });
    await client.searchCatalog({ query: "c" });
    expect(calls).toHaveLength(1);
    clock.time += 31_000;
    await client.searchCatalog({ query: "d" });
    expect(calls).toHaveLength(2);

    const skewed = tokenFetcher([jwt({ exp: Math.floor((clock.now() - 60 * MINUTE) / 1000) })]);
    const second = tokenClient([ok], skewed.fetcher, clock);
    for (const query of ["a", "b", "c"]) await second.client.searchCatalog({ query });
    expect(skewed.calls).toHaveLength(1);
  });

  it("refreshes once and retries once on HTTP 401", async () => {
    const { fetcher, calls } = tokenFetcher(["opaque-token-1", "opaque-token-2"]);
    const unauthorized: UcpResponse = { status: 401, headers: {}, body: undefined };
    const { client, requests } = tokenClient([unauthorized, ok], fetcher);
    await expect(client.searchCatalog({ query: "a" })).resolves.toEqual({ products: [] });
    expect(calls).toHaveLength(2);
    expect(requests.map((r) => r.headers["authorization"])).toEqual([
      "Bearer opaque-token-1",
      "Bearer opaque-token-2",
    ]);
  });

  it("fails with auth_failed when the refreshed token is also rejected", async () => {
    const { fetcher, calls } = tokenFetcher(["opaque-token-1", "opaque-token-2"]);
    const { client, requests } = tokenClient(
      [{ status: 401, headers: {}, body: undefined }],
      fetcher,
    );
    await expect(client.searchCatalog({ query: "a" })).rejects.toMatchObject({
      code: "auth_failed",
      httpStatus: 401,
    });
    expect(calls).toHaveLength(2);
    expect(requests).toHaveLength(2);
  });

  it("fails with auth_failed when the token endpoint refuses the credentials", async () => {
    const { fetcher, calls } = tokenFetcher(["unused"], 401);
    const { client, requests } = tokenClient([ok], fetcher);
    const error = await rejection(client.searchCatalog({ query: "a" }));
    expect(error).toMatchObject({ code: "auth_failed" });
    expect(field(error, "hint")).toContain("SHOPIFY_CLIENT_SECRET");
    expect(calls).toHaveLength(1);
    expect(requests).toHaveLength(0);
  });

  it("never logs the token or the client secret", async () => {
    const lines: string[] = [];
    const push = (message: string, fields?: Readonly<Record<string, unknown>>): void => {
      lines.push(`${message} ${JSON.stringify(fields)}`);
    };
    const logger: Logger = { debug: push, info: push, warn: push, error: push };
    const { fetcher } = tokenFetcher(["opaque-token-secret-1", "opaque-token-secret-2"]);
    const { client } = tokenClient(
      [
        { status: 401, headers: {}, body: undefined },
        { status: 503, headers: {}, body: undefined },
        ok,
      ],
      fetcher,
      new FakeClock(),
      logger,
    );
    await client.searchCatalog({ query: "a" });
    expect(lines.length).toBeGreaterThan(0);
    const out = lines.join("\n");
    expect(out).not.toContain("opaque-token-secret");
    expect(out).not.toContain("client-secret-xyz-1");
  });
});

describe("buyer IP (ADR-001 decision 3)", () => {
  it("refuses a Token shop call without a buyer before any I/O", async () => {
    const { fetcher, calls } = tokenFetcher(["opaque-token-1"]);
    const { client, requests } = tokenClient([ok], fetcher);
    const error = await rejection(
      client.searchCatalog({ query: "a", target: { kind: "shop", shop: SHOP } }),
    );
    expect(error).toMatchObject({ code: "buyer_ip_required" });
    expect(field(error, "hint")).toContain("TOTE_BUYER_IP");
    expect(requests).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("sends Shopify-Buyer-IP on Token shop calls only", async () => {
    const { fetcher } = tokenFetcher(["opaque-token-1"]);
    const { client, requests } = tokenClient([ok], fetcher);
    const buyer = { ip: parseBuyerIp("81.2.69.142") };
    await client.searchCatalog({ query: "a", target: { kind: "shop", shop: SHOP } }, { buyer });
    await client.searchCatalog({ query: "a" }, { buyer });
    expect(requests[0]?.headers["shopify-buyer-ip"]).toBe("81.2.69.142");
    expect(requests[1]?.headers["shopify-buyer-ip"]).toBeUndefined();
  });
});

describe("Signed tier (validation only)", () => {
  const p256 = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
    type: "pkcs8",
    format: "pem",
  });
  const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" }).privateKey.export({
    type: "pkcs8",
    format: "pem",
  });

  function signed(pem: string, keyId = "key-1") {
    const { transport } = fakeHttp([ok]);
    return createClient(
      {
        auth: { tier: "signed", keyId, privateKeyPem: createSecret(pem) },
        endpointPolicy: { mode: "allowlist", shops: [SHOP], allowGlobalCatalog: false },
        transport,
        agentProfileUrl: TEST_PROFILE,
      },
      { clock: new FakeClock(), limiters: new LimiterRegistry() },
    );
  }

  it("accepts an ECDSA P-256 PKCS#8 key and returns not_implemented on calls", async () => {
    const client = signed(String(p256));
    expect(client.tier).toBe("signed");
    await expect(
      client.searchCatalog({ query: "a", target: { kind: "shop", shop: SHOP } }),
    ).rejects.toMatchObject({
      code: "not_implemented",
    });
  });

  it("refuses Global Catalog for a Signed client", async () => {
    await expect(signed(String(p256)).searchCatalog({ query: "a" })).rejects.toMatchObject({
      code: "endpoint_not_allowed",
    });
  });

  it("rejects a non-P-256 key, a malformed key and an empty key id", () => {
    expect(() => signed(String(p384))).toThrow(expect.objectContaining({ code: "config" }));
    expect(() => signed("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----")).toThrow(
      expect.objectContaining({ code: "config" }),
    );
    expect(() => signed(String(p256), "")).toThrow(expect.objectContaining({ code: "config" }));
  });
});

/** A token fetcher whose answer the test releases, so two mints can overlap. */
function gatedFetcher(): { fetcher: TokenFetcher; calls: number; release: () => void } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = {
    calls: 0,
    release: () => release(),
    fetcher: (async () => {
      state.calls += 1;
      await gate;
      return { status: 200, body: { access_token: "opaque-token-gated" } };
    }) satisfies TokenFetcher,
  };
  return state;
}

describe("Token refresh single flight", () => {
  const auth = {
    tier: "token",
    clientId: "client-id-1",
    clientSecret: createSecret("client-secret-xyz-1"),
  } as const;

  it("keeps one refresh in flight for overlapping callers", async () => {
    const gated = gatedFetcher();
    const provider = createAuthProvider(auth, new FakeClock(), gated.fetcher);
    const signal = new AbortController().signal;
    const first = provider.headers(signal);
    const second = provider.headers(signal);
    await Promise.resolve();
    expect(gated.calls).toBe(1);
    gated.release();
    await expect(Promise.all([first, second])).resolves.toEqual([
      { authorization: "Bearer opaque-token-gated" },
      { authorization: "Bearer opaque-token-gated" },
    ]);
    expect(gated.calls).toBe(1);
  });

  it("does not fail other waiters when the first caller aborts", async () => {
    const gated = gatedFetcher();
    const provider = createAuthProvider(auth, new FakeClock(), gated.fetcher);
    const firstCaller = new AbortController();
    const first = provider.headers(firstCaller.signal);
    const second = provider.headers(new AbortController().signal);
    firstCaller.abort();
    expect(await rejection(first)).toMatchObject({ code: "timeout", requestSent: false });
    gated.release();
    await expect(second).resolves.toEqual({ authorization: "Bearer opaque-token-gated" });
    expect(gated.calls).toBe(1);
  });
});
