// Client paths the first review round found untested: the per-shop Retry-After block,
// result.isError, buyer IP scrubbing and the total-budget check before a retry sleep.
import { describe, expect, it } from "vitest";
import { createClient } from "../src/client.js";
import type { HttpTransport, UcpClientConfig, UcpRequest, UcpResponse } from "../src/index.js";
import { LimiterRegistry } from "../src/limiter.js";
import { parseBuyerIp, parseShopDomain } from "../src/parsers.js";
import { createSecret, scrubString } from "../src/redacted.js";
import { FakeClock, rejection, rpcResult, scriptedTransport, TEST_PROFILE } from "./helpers.js";

const SHOP = parseShopDomain("example-running.myshopify.com");
const OTHER_SHOP = parseShopDomain("other-shop.myshopify.com");
const shopTarget = { kind: "shop", shop: SHOP } as const;

function rateLimited(retryAfterSeconds: number): UcpResponse {
  return { status: 429, headers: { "retry-after": String(retryAfterSeconds) }, body: undefined };
}

function offline(
  responses: readonly UcpResponse[],
  extra: Partial<Pick<UcpClientConfig, "retry" | "timeouts">> = {},
) {
  const { transport, requests } = scriptedTransport(responses);
  const clock = new FakeClock();
  const times: number[] = [];
  const client = createClient(
    {
      auth: { tier: "anonymous" },
      endpointPolicy: { mode: "offline" },
      transport: {
        kind: "fixture",
        send: (request, signal) => {
          times.push(clock.now());
          return transport.send(request, signal);
        },
      },
      agentProfileUrl: TEST_PROFILE,
      ...extra,
    },
    { clock, random: () => 0, limiters: new LimiterRegistry() },
  );
  return { client, requests, clock, times };
}

describe("per-shop Retry-After block (decision 4)", () => {
  it("makes the next call to the same shop wait, and not calls to other shops", async () => {
    const ok = rpcResult({ products: [] });
    const { client, clock, times } = offline([rateLimited(5), ok, ok], {
      retry: { maxAttempts: 1 },
    });
    const start = clock.now();
    expect(await rejection(client.searchCatalog({ query: "a", target: shopTarget }))).toMatchObject(
      { code: "rate_limited", retryAfterMs: 5000 },
    );
    await client.searchCatalog({ query: "b", target: { kind: "shop", shop: OTHER_SHOP } });
    expect(times[1]).toBe(start);
    await client.searchCatalog({ query: "c", target: shopTarget });
    expect(clock.sleeps).toEqual([5000]);
    expect(times[2]).toBe(start + 5000);
  });
});

describe("result.isError", () => {
  it("is a tool_error even when structuredContent is present", async () => {
    const response: UcpResponse = {
      status: 200,
      headers: {},
      body: {
        jsonrpc: "2.0",
        id: 1,
        result: { isError: true, structuredContent: { products: [] } },
      },
    };
    const { client, requests } = offline([response]);
    expect(await rejection(client.searchCatalog({ query: "a" }))).toMatchObject({
      code: "tool_error",
    });
    expect(requests).toHaveLength(1);
  });
});

describe("total budget", () => {
  it("throws the last error, Retry-After kept, when the wait would cross the budget", async () => {
    const { client, clock, requests } = offline([rateLimited(20)], {
      timeouts: { attemptMs: 10_000, totalMs: 15_000 },
    });
    const error = await rejection(client.searchCatalog({ query: "a" }));
    expect(error).toMatchObject({ code: "rate_limited", retryAfterMs: 20_000 });
    expect(clock.sleeps).toEqual([]);
    expect(requests).toHaveLength(1);
  });
});

describe("buyer IP", () => {
  it("is registered with the log scrubber when a Token shop call sends it", async () => {
    const ipText = "81.2.69.142";
    expect(scrubString(`buyer ${ipText}`)).toBe(`buyer ${ipText}`);
    const requests: UcpRequest[] = [];
    const transport: HttpTransport = {
      kind: "http",
      send: (request) => {
        requests.push(request);
        return Promise.resolve(rpcResult({ products: [] }));
      },
    };
    const client = createClient(
      {
        auth: {
          tier: "token",
          clientId: "client-id-1",
          clientSecret: createSecret("secret-abc-1"),
        },
        endpointPolicy: { mode: "discovered", extraShops: [SHOP] },
        transport,
        agentProfileUrl: TEST_PROFILE,
      },
      {
        clock: new FakeClock(),
        random: () => 0,
        limiters: new LimiterRegistry(),
        tokenFetcher: () => Promise.resolve({ status: 200, body: { access_token: "tok-123456" } }),
      },
    );
    await client.searchCatalog(
      { query: "a", target: shopTarget },
      { buyer: { ip: parseBuyerIp(ipText) } },
    );
    expect(requests[0]?.headers["shopify-buyer-ip"]).toBe(ipText);
    expect(scrubString(`buyer ${ipText}`)).toBe("buyer [redacted]");
  });
});
