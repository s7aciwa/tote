import { describe, expect, it } from "vitest";
import type { PinnedPost, PinnedPoster, RawResponse, Resolver } from "../src/https.js";
import { pinnedLookup, resolvePinnedAddress } from "../src/https.js";
import type { UcpRequest } from "../src/index.js";
import { parseShopDomain } from "../src/parsers.js";
import { createHttpTransport } from "../src/transport.js";
import { field } from "./helpers.js";

function resolverOf(...addresses: string[]): { resolver: Resolver; lookups: string[] } {
  const lookups: string[] = [];
  return {
    lookups,
    resolver: (hostname) => {
      lookups.push(hostname);
      return Promise.resolve(
        addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
      );
    },
  };
}

function posterOf(response: (post: PinnedPost) => RawResponse): {
  poster: PinnedPoster;
  posts: PinnedPost[];
} {
  const posts: PinnedPost[] = [];
  return {
    posts,
    poster: (post) => {
      posts.push(post);
      return Promise.resolve(response(post));
    },
  };
}

const echoResult = (post: PinnedPost): RawResponse => {
  const id = field(JSON.parse(post.body), "id");
  return {
    status: 200,
    headers: {},
    text: JSON.stringify({ jsonrpc: "2.0", id, result: { structuredContent: {} } }),
  };
};

const shopRequest: UcpRequest = {
  endpoint: { kind: "shop", shop: parseShopDomain("example-running.myshopify.com") },
  tool: "get_cart",
  arguments: { id: "x" },
  headers: { authorization: "Bearer t" },
};

describe("DNS refusal and pinning (ADR-001 decision 8, point 4)", () => {
  it.each([
    ["127.0.0.1"],
    ["10.0.0.5"],
    ["169.254.169.254"],
    ["0.0.0.0"],
    ["::1"],
    ["fe80::1"],
    ["::ffff:127.0.0.1"],
    ["::ffff:192.168.0.1"],
    ["93.184.216.34", "10.0.0.1"],
  ])("refuses a host that resolves to %s before connecting", async (...addresses) => {
    const { resolver } = resolverOf(...addresses);
    const { poster, posts } = posterOf(echoResult);
    const transport = createHttpTransport({ resolver, poster });
    await expect(transport.send(shopRequest, AbortSignal.timeout(1000))).rejects.toMatchObject({
      code: "endpoint_not_allowed",
      requestSent: false,
    });
    expect(posts).toHaveLength(0);
  });

  it("resolves once and connects to the accepted address with the original host name", async () => {
    const { resolver, lookups } = resolverOf("93.184.216.34", "2606:2800:220:1::1");
    const { poster, posts } = posterOf(echoResult);
    const transport = createHttpTransport({ resolver, poster });
    const response = await transport.send(shopRequest, AbortSignal.timeout(1000));
    expect(response.status).toBe(200);
    expect(lookups).toEqual(["example-running.myshopify.com"]);
    expect(posts[0]?.hostname).toBe("example-running.myshopify.com");
    expect(posts[0]?.address).toEqual({ address: "93.184.216.34", family: 4 });
    expect(posts[0]?.path).toBe("/api/ucp/mcp");
    expect(posts[0]?.headers["authorization"]).toBe("Bearer t");
    expect(posts[0]?.headers["content-type"]).toBe("application/json");
  });

  it("sends JSON-RPC 2.0 tools/call to the fixed Global Catalog host", async () => {
    const { resolver, lookups } = resolverOf("93.184.216.34");
    const { poster, posts } = posterOf(echoResult);
    await createHttpTransport({ resolver, poster }).send(
      {
        endpoint: { kind: "global-catalog" },
        tool: "search_catalog",
        arguments: { catalog: { query: "q" } },
        headers: {},
      },
      AbortSignal.timeout(1000),
    );
    expect(lookups).toEqual(["catalog.shopify.com"]);
    const body: unknown = JSON.parse(posts[0]?.body ?? "{}");
    expect(body).toMatchObject({
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "search_catalog", arguments: { catalog: { query: "q" } } },
    });
  });

  it("the pinned lookup never resolves again", () => {
    const lookup = pinnedLookup({ address: "93.184.216.34", family: 4 });
    const answers: unknown[] = [];
    lookup("evil.example", { all: false }, (_error, address, family) =>
      answers.push(address, family),
    );
    lookup("evil.example", { all: true }, (_error, address) => answers.push(address));
    expect(answers).toEqual(["93.184.216.34", 4, [{ address: "93.184.216.34", family: 4 }]]);
  });

  it("reports DNS failure as a network error before any byte is sent", async () => {
    await expect(
      resolvePinnedAddress("example.com", () => Promise.reject(new Error("ENOTFOUND"))),
    ).rejects.toMatchObject({ code: "network", requestSent: false });
    await expect(
      resolvePinnedAddress("example.com", () => Promise.resolve([])),
    ).rejects.toMatchObject({
      code: "network",
      requestSent: false,
    });
  });
});

describe("HTTP transport framing", () => {
  it("refuses tool names outside the allowlist", async () => {
    const { resolver } = resolverOf("93.184.216.34");
    const { poster, posts } = posterOf(echoResult);
    const transport = createHttpTransport({ resolver, poster });
    const forged = { ...shopRequest, tool: "complete_checkout" };
    await expect(
      Reflect.apply(transport.send, transport, [forged, AbortSignal.timeout(1000)]),
    ).rejects.toMatchObject({
      code: "tool_not_allowed",
    });
    expect(posts).toHaveLength(0);
  });

  it("refuses a forged shop endpoint that is not a bare hostname", async () => {
    const { resolver, lookups } = resolverOf("93.184.216.34");
    const { poster } = posterOf(echoResult);
    const transport = createHttpTransport({ resolver, poster });
    const forged = { ...shopRequest, endpoint: { kind: "shop", shop: "127.0.0.1" } };
    await expect(
      Reflect.apply(transport.send, transport, [forged, AbortSignal.timeout(1000)]),
    ).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(lookups).toHaveLength(0);
  });

  it.each([301, 302, 307, 308])("refuses a %i redirect without following it", async (status) => {
    const { resolver, lookups } = resolverOf("93.184.216.34");
    const redirect = posterOf(() => ({
      status,
      headers: { location: "https://127.0.0.1/" },
      text: "",
    }));
    await expect(
      createHttpTransport({ resolver, poster: redirect.poster }).send(
        shopRequest,
        AbortSignal.timeout(1000),
      ),
    ).rejects.toMatchObject({ code: "http", httpStatus: status, retryable: false });
    expect(redirect.posts).toHaveLength(1);
    expect(lookups).toHaveLength(1);
  });

  it("rejects a JSON-RPC response with another id, and passes malformed JSON on as undefined", async () => {
    const { resolver } = resolverOf("93.184.216.34");
    const wrongId = posterOf(() => ({
      status: 200,
      headers: {},
      text: '{"jsonrpc":"2.0","id":999,"result":{}}',
    }));
    await expect(
      createHttpTransport({ resolver, poster: wrongId.poster }).send(
        shopRequest,
        AbortSignal.timeout(1000),
      ),
    ).rejects.toMatchObject({ code: "protocol" });
    const html = posterOf(() => ({ status: 502, headers: {}, text: "<html>bad gateway</html>" }));
    const response = await createHttpTransport({ resolver, poster: html.poster }).send(
      shopRequest,
      AbortSignal.timeout(1000),
    );
    expect(response).toEqual({ status: 502, headers: {}, body: undefined });
  });
});
