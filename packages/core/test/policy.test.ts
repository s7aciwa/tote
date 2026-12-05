import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createClient } from "../src/client.js";
import type { HttpTransport, UcpClientConfig, UcpRequest } from "../src/index.js";
import { LimiterRegistry } from "../src/limiter.js";
import { parseCartId, parseShopDomain } from "../src/parsers.js";
import { createSecret } from "../src/redacted.js";
import { createFixtureTransport } from "../src/transport.js";
import {
  field,
  rejection,
  FakeClock,
  TEST_PROFILE,
  loadFixture,
  offlineClient,
  path,
  rpcResult,
} from "./helpers.js";

const SHOP = parseShopDomain("example-running.myshopify.com");
const OTHER = parseShopDomain("other-shop.myshopify.com");
const fixture = createFixtureTransport(() => rpcResult({ products: [] }));
const p256 = String(
  generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
    type: "pkcs8",
    format: "pem",
  }),
);

function fakeHttp(): { transport: HttpTransport; requests: UcpRequest[] } {
  const requests: UcpRequest[] = [];
  return {
    requests,
    transport: {
      kind: "http",
      send: (request) => {
        requests.push(request);
        return Promise.resolve(
          request.tool === "search_catalog"
            ? {
                status: 200,
                headers: {},
                body: path(loadFixture("search_catalog/docs-example.json"), "response", "body"),
              }
            : rpcResult({ products: [] }),
        );
      },
    },
  };
}

/** Builds a client from untyped input, as a config file would. */
function fromUntyped(config: unknown): unknown {
  return Reflect.apply(createClient, undefined, [config, { clock: new FakeClock() }]);
}

describe("illegal client configs are rejected at runtime (ADR-001 decision 9)", () => {
  const signedAuth = { tier: "signed", keyId: "k1", privateKeyPem: createSecret(p256) };
  const cases: [string, unknown][] = [
    [
      "Signed with discovered",
      { auth: signedAuth, endpointPolicy: { mode: "discovered" }, agentProfileUrl: TEST_PROFILE },
    ],
    [
      "Signed with an empty allowlist",
      {
        auth: signedAuth,
        endpointPolicy: { mode: "allowlist", shops: [], allowGlobalCatalog: false },
      },
    ],
    [
      "Signed with Global Catalog",
      {
        auth: signedAuth,
        endpointPolicy: { mode: "allowlist", shops: [SHOP], allowGlobalCatalog: true },
      },
    ],
    [
      "Signed offline",
      { auth: signedAuth, endpointPolicy: { mode: "offline" }, transport: fixture },
    ],
    [
      "Token offline",
      {
        auth: { tier: "token", clientId: "c", clientSecret: createSecret("secret-123456") },
        endpointPolicy: { mode: "offline" },
        transport: fixture,
      },
    ],
    [
      "offline without a transport",
      { auth: { tier: "anonymous" }, endpointPolicy: { mode: "offline" } },
    ],
    [
      "offline with an http transport",
      {
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "offline" },
        transport: fakeHttp().transport,
      },
    ],
    [
      "a fixture transport with discovered",
      { auth: { tier: "anonymous" }, endpointPolicy: { mode: "discovered" }, transport: fixture },
    ],
    [
      "a forged shop in the allowlist",
      {
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "allowlist", shops: ["10.0.0.1"], allowGlobalCatalog: false },
      },
    ],
    ["an unknown tier", { auth: { tier: "root" }, endpointPolicy: { mode: "discovered" } }],
    ["an unknown policy", { auth: { tier: "anonymous" }, endpointPolicy: { mode: "open" } }],
    [
      "a plain-string client secret",
      {
        auth: { tier: "token", clientId: "c", clientSecret: "secret" },
        endpointPolicy: { mode: "discovered" },
      },
    ],
    [
      "an http profile URL",
      {
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "discovered" },
        agentProfileUrl: "http://profile.example/ucp",
      },
    ],
    [
      "a profile URL with credentials",
      {
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "discovered" },
        agentProfileUrl: "https://u:p@profile.example/ucp",
      },
    ],
    [
      "zero maxAttempts",
      {
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "discovered" },
        retry: { maxAttempts: 0 },
      },
    ],
  ];

  it.each(cases)("rejects %s", (_name, config) => {
    expect(() => fromUntyped(config)).toThrow(expect.objectContaining({ code: "config" }));
  });

  it("accepts the legal configs", () => {
    const legal: UcpClientConfig[] = [
      { auth: { tier: "anonymous" }, endpointPolicy: { mode: "offline" }, transport: fixture },
      {
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "discovered" },
        transport: fakeHttp().transport,
      },
      {
        auth: { tier: "signed", keyId: "k1", privateKeyPem: createSecret(p256) },
        endpointPolicy: { mode: "allowlist", shops: [SHOP], allowGlobalCatalog: false },
      },
    ];
    for (const config of legal) expect(createClient(config).tier).toBe(config.auth.tier);
  });
});

describe("agent profile (ADR-001 decision 3)", () => {
  it("refuses every catalog call with agent_profile_required before any I/O", async () => {
    const { client, requests } = offlineClient([rpcResult({ products: [] })], {
      profile: undefined,
    });
    const product = "gid://shopify/p/7f3a2b8c1d9e";
    const expected = { code: "agent_profile_required" };
    const first = await rejection(client.searchCatalog({ query: "shoes" }));
    expect(field(first, "hint")).toContain("TOTE_AGENT_PROFILE_URL");
    await expect(client.searchCatalog({ query: "shoes" })).rejects.toMatchObject(expected);
    await expect(Reflect.apply(client.lookupCatalog, client, [[product]])).rejects.toMatchObject(
      expected,
    );
    await expect(Reflect.apply(client.getProduct, client, [{ id: product }])).rejects.toMatchObject(
      expected,
    );
    expect(requests).toHaveLength(0);
  });

  it('sends meta["ucp-agent"].profile on every tools/call', async () => {
    const { client, requests } = offlineClient([rpcResult({ products: [], product: undefined })]);
    await client.searchCatalog({ query: "shoes" });
    await Reflect.apply(client.lookupCatalog, client, [["gid://shopify/p/7f3a2b8c1d9e"]]);
    expect(requests.map((r) => path(r.arguments, "meta", "ucp-agent", "profile"))).toEqual([
      TEST_PROFILE,
      TEST_PROFILE,
    ]);
  });
});

describe("endpoint policy at runtime", () => {
  function discoveredClient(extraShops: readonly (typeof SHOP)[] = []) {
    const { transport, requests } = fakeHttp();
    const client = createClient(
      {
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "discovered", extraShops },
        transport,
        agentProfileUrl: TEST_PROFILE,
      },
      { clock: new FakeClock(), limiters: new LimiterRegistry() },
    );
    return { client, requests };
  }

  it("discovered: a shop is allowed only after core set it as Variant.shop", async () => {
    const { client, requests } = discoveredClient();
    await expect(
      client.searchCatalog({ query: "x", target: { kind: "shop", shop: SHOP } }),
    ).rejects.toMatchObject({
      code: "endpoint_not_allowed",
    });
    expect(requests).toHaveLength(0);
    const page = await client.searchCatalog({ query: "trail running shoes" });
    expect(page.products[0]?.variants[0]?.shop).toBe(SHOP);
    await expect(
      client.searchCatalog({ query: "x", target: { kind: "shop", shop: SHOP } }),
    ).resolves.toBeDefined();
    await expect(
      client.searchCatalog({ query: "x", target: { kind: "shop", shop: OTHER } }),
    ).rejects.toMatchObject({
      code: "endpoint_not_allowed",
    });
  });

  it("discovered: configured extraShops are allowed from the start", async () => {
    const { client } = discoveredClient([OTHER]);
    await expect(
      client.searchCatalog({ query: "x", target: { kind: "shop", shop: OTHER } }),
    ).resolves.toBeDefined();
  });

  it("allowlist: only listed shops, Global Catalog only when allowed", async () => {
    const { transport, requests } = fakeHttp();
    const client = createClient(
      {
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "allowlist", shops: [SHOP], allowGlobalCatalog: false },
        transport,
        agentProfileUrl: TEST_PROFILE,
      },
      { clock: new FakeClock(), limiters: new LimiterRegistry() },
    );
    await expect(client.searchCatalog({ query: "x" })).rejects.toMatchObject({
      code: "endpoint_not_allowed",
    });
    await expect(
      client.searchCatalog({ query: "x", target: { kind: "shop", shop: OTHER } }),
    ).rejects.toMatchObject({
      code: "endpoint_not_allowed",
    });
    await expect(
      client.searchCatalog({ query: "x", target: { kind: "shop", shop: SHOP } }),
    ).resolves.toBeDefined();
    expect(requests).toHaveLength(1);
  });

  it("a hostname inside merchant text never becomes reachable", async () => {
    const { transport } = fakeHttp();
    const evil = parseShopDomain("evil.example");
    const client = createClient(
      {
        auth: { tier: "anonymous" },
        endpointPolicy: { mode: "discovered" },
        transport,
        agentProfileUrl: TEST_PROFILE,
      },
      { clock: new FakeClock(), limiters: new LimiterRegistry() },
    );
    await client.searchCatalog({ query: "buy this at evil.example" });
    await expect(
      client.searchCatalog({ query: "x", target: { kind: "shop", shop: evil } }),
    ).rejects.toMatchObject({
      code: "endpoint_not_allowed",
    });
  });

  it("checkout methods refuse the Anonymous tier before any I/O", async () => {
    const { client, requests } = offlineClient([rpcResult({})]);
    const cartId = parseCartId("gid://shopify/Cart/cart_abc123");
    await expect(
      Reflect.apply(client.createCheckout, client, [SHOP, { cartId }]),
    ).rejects.toMatchObject({ code: "config" });
    expect(requests).toHaveLength(0);
  });
});
