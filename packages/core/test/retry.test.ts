import { describe, expect, it } from "vitest";
import { UcpError } from "../src/errors.js";
import type { UcpToolName } from "../src/index.js";
import {
  DEFAULT_RETRY_POLICY,
  backoffDelayMs,
  isRetryable,
  parseRetryAfterMs,
  toolGroup,
} from "../src/retry.js";
import { createClient } from "../src/client.js";
import { LimiterRegistry } from "../src/limiter.js";
import { createFixtureTransport } from "../src/transport.js";
import { FakeClock, TEST_PROFILE, fixtureResponse, offlineClient, rpcResult } from "./helpers.js";

const status = (code: number): UcpError =>
  new UcpError("http", { httpStatus: code, retryable: code === 408 || code >= 500 });

describe("retry table (ADR-001 decision 4)", () => {
  const reads: UcpToolName[] = [
    "search_catalog",
    "lookup_catalog",
    "get_product",
    "get_cart",
    "get_checkout",
  ];
  const replaces: UcpToolName[] = ["update_cart", "update_checkout"];
  const cancels: UcpToolName[] = ["cancel_cart", "cancel_checkout"];
  const creates: UcpToolName[] = ["create_cart", "create_checkout"];

  it("groups every tool", () => {
    for (const tool of reads) expect(toolGroup(tool)).toBe("read");
    for (const tool of replaces) expect(toolGroup(tool)).toBe("replace");
    for (const tool of cancels) expect(toolGroup(tool)).toBe("cancel");
    for (const tool of creates) expect(toolGroup(tool)).toBe("create");
  });

  it.each(["read", "replace", "cancel"] as const)(
    "%s retries on 429, 408, 5xx, timeout, network",
    (group) => {
      expect(isRetryable(new UcpError("rate_limited", { httpStatus: 429 }), group)).toBe(true);
      expect(isRetryable(status(408), group)).toBe(true);
      expect(isRetryable(status(500), group)).toBe(true);
      expect(isRetryable(status(503), group)).toBe(true);
      expect(isRetryable(new UcpError("timeout"), group)).toBe(true);
      expect(isRetryable(new UcpError("network"), group)).toBe(true);
    },
  );

  it.each(["read", "replace", "cancel", "create"] as const)(
    "%s never retries 400, 401, 403, 404, 422 or a result",
    (group) => {
      for (const code of [400, 401, 403, 404, 422])
        expect(isRetryable(status(code), group)).toBe(false);
      expect(isRetryable(new UcpError("auth_failed", { httpStatus: 401 }), group)).toBe(false);
      expect(isRetryable(new UcpError("tool_error"), group)).toBe(false);
      expect(isRetryable(new UcpError("protocol"), group)).toBe(false);
      expect(isRetryable(new UcpError("invalid_response"), group)).toBe(false);
    },
  );

  it("create retries only on 429 and before any request byte was written", () => {
    expect(isRetryable(new UcpError("rate_limited"), "create")).toBe(true);
    expect(isRetryable(new UcpError("network", { requestSent: false }), "create")).toBe(true);
    expect(isRetryable(new UcpError("network", { requestSent: true }), "create")).toBe(false);
    expect(isRetryable(new UcpError("timeout"), "create")).toBe(false);
    expect(isRetryable(status(503), "create")).toBe(false);
  });
});

describe("backoff and Retry-After", () => {
  it("uses full jitter capped at maxDelayMs", () => {
    expect(backoffDelayMs(DEFAULT_RETRY_POLICY, 0, () => 0.999)).toBe(249);
    expect(backoffDelayMs(DEFAULT_RETRY_POLICY, 2, () => 0.5)).toBe(500);
    expect(backoffDelayMs(DEFAULT_RETRY_POLICY, 10, () => 0.5)).toBe(4000);
    expect(backoffDelayMs(DEFAULT_RETRY_POLICY, 3, () => 0)).toBe(0);
  });

  it("parses seconds and HTTP dates", () => {
    const now = Date.parse("2026-11-12T10:00:00Z");
    expect(parseRetryAfterMs("30", now)).toBe(30000);
    expect(parseRetryAfterMs("Thu, 12 Nov 2026 10:00:05 GMT", now)).toBe(5000);
    expect(parseRetryAfterMs("Thu, 12 Nov 2026 09:00:00 GMT", now)).toBe(0);
    expect(parseRetryAfterMs("soon", now)).toBeUndefined();
    expect(parseRetryAfterMs(undefined, now)).toBeUndefined();
  });
});

const page = rpcResult({ products: [] });

describe("client retries", () => {
  it("waits max(Retry-After, backoff) after a 429, then succeeds", async () => {
    const { client, requests, clock } = offlineClient([
      { status: 429, headers: { "retry-after": "2" }, body: undefined },
      page,
    ]);
    await expect(client.searchCatalog({ query: "shoes" })).resolves.toEqual({ products: [] });
    expect(requests).toHaveLength(2);
    expect(clock.sleeps).toContain(2000);
  });

  it("uses the docs 429 example: Retry-After 30 s is within the 30 s cap, so it waits", async () => {
    const { client, clock } = offlineClient([
      fixtureResponse("errors/rate-limited-429.json"),
      page,
    ]);
    await client.searchCatalog({ query: "shoes" });
    expect(clock.sleeps).toContain(30000);
  });

  it("fails fast when Retry-After exceeds maxRetryAfterMs", async () => {
    const { client, requests } = offlineClient([
      { status: 429, headers: { "retry-after": "120" }, body: undefined },
    ]);
    await expect(client.searchCatalog({ query: "shoes" })).rejects.toMatchObject({
      code: "rate_limited",
      retryAfterMs: 120000,
      retryable: false,
      tool: "search_catalog",
    });
    expect(requests).toHaveLength(1);
  });

  it("gives up after maxAttempts on 5xx", async () => {
    const { client, requests } = offlineClient([{ status: 503, headers: {}, body: undefined }]);
    await expect(client.searchCatalog({ query: "shoes" })).rejects.toMatchObject({
      code: "http",
      httpStatus: 503,
    });
    expect(requests).toHaveLength(4);
  });

  it.each([400, 403, 404, 422])("does not retry HTTP %i", async (code) => {
    const { client, requests } = offlineClient([{ status: code, headers: {}, body: undefined }]);
    await expect(client.searchCatalog({ query: "shoes" })).rejects.toBeInstanceOf(UcpError);
    expect(requests).toHaveLength(1);
  });

  it("does not retry a JSON-RPC error or a malformed body", async () => {
    const rpcError = {
      status: 200,
      headers: {},
      body: { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "x" } },
    };
    const first = offlineClient([rpcError]);
    await expect(first.client.searchCatalog({ query: "shoes" })).rejects.toMatchObject({
      code: "tool_error",
    });
    expect(first.requests).toHaveLength(1);
    const second = offlineClient([{ status: 200, headers: {}, body: "<html>" }]);
    await expect(second.client.searchCatalog({ query: "shoes" })).rejects.toMatchObject({
      code: "protocol",
    });
    expect(second.requests).toHaveLength(1);
  });

  it("returns an HTTP 200 business outcome (not_found message) without retrying", async () => {
    const { client, requests } = offlineClient([
      rpcResult({
        products: [],
        messages: [
          { type: "info", code: "not_found", content: "gid://shopify/ProductVariant/87654321" },
        ],
      }),
    ]);
    await expect(client.lookupCatalog([])).rejects.toMatchObject({ code: "invalid_input" });
    expect(requests).toHaveLength(0);
    expect(await client.searchCatalog({ query: "x" })).toEqual({ products: [] });
    expect(requests).toHaveLength(1);
  });

  it("retries a network error", async () => {
    const { client, requests } = offlineClient([new Error("socket hang up"), page]);
    await expect(client.searchCatalog({ query: "shoes" })).resolves.toEqual({ products: [] });
    expect(requests).toHaveLength(2);
  });

  it("retries a per-attempt timeout, then succeeds", async () => {
    let calls = 0;
    const transport = createFixtureTransport(
      (_request, signal) =>
        new Promise((resolve, reject) => {
          calls += 1;
          if (calls > 1) {
            resolve(page);
            return;
          }
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    );
    const client = createClient(
      {
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "offline" },
        transport,
        agentProfileUrl: TEST_PROFILE,
        timeouts: { attemptMs: 20 },
      },
      { clock: new FakeClock(), random: () => 0, limiters: new LimiterRegistry() },
    );
    await expect(client.searchCatalog({ query: "shoes" })).resolves.toEqual({ products: [] });
    expect(calls).toBe(2);
  });

  it("stops at once when the caller aborts", async () => {
    const { client, requests } = offlineClient([page]);
    await expect(
      client.searchCatalog({ query: "shoes" }, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({
      code: "timeout",
      retryable: false,
    });
    expect(requests).toHaveLength(0);
  });

  it("turns an abort during the rate-limit wait into a UcpError", async () => {
    const controller = new AbortController();
    const clock = new FakeClock();
    clock.sleep = () => {
      controller.abort();
      return Promise.reject(new Error("aborted"));
    };
    const { client } = offlineClient([page, page], { clock });
    await client.searchCatalog({ query: "a" });
    await expect(
      client.searchCatalog({ query: "b" }, { signal: controller.signal }),
    ).rejects.toMatchObject({
      code: "timeout",
      tool: "search_catalog",
    });
  });

  it("maps the docs 422 example to auth_failed without retrying", async () => {
    const { client } = offlineClient([fixtureResponse("errors/buyer-ip-422.json")]);
    await expect(client.searchCatalog({ query: "shoes" })).rejects.toMatchObject({
      code: "auth_failed",
      httpStatus: 422,
    });
  });
});
