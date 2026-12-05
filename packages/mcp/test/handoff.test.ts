/**
 * T-07b item 2b: the loopback handoff page. Requests go over an in-process stream pair
 * handed to the node:http server, so the network guard on TCP connects stays on. listen()
 * calls dns.lookup even for an IP literal, so dns.lookup answers IP literals only while this
 * file runs (the same stub as http.test.ts).
 */
import dns from "node:dns";
import { request } from "node:http";
import { isIP } from "node:net";
import { duplexPair } from "node:stream";
import { createHandoffVault } from "@tote/core";
import { fakeContinueUrl } from "@tote/core/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { HANDOFF_TTL_MS, startHandoffPage, type HandoffPage } from "../src/handoff.js";
import {
  at,
  call,
  CHECKOUT_URL,
  connect,
  memoryLogger,
  realTools,
  SENTINEL,
  SHOP,
  VARIANT_ID,
} from "./helpers.js";

const open: HandoffPage[] = [];
const guardedLookup: unknown = Reflect.get(dns, "lookup");

function literalLookup(host: string, ...rest: readonly unknown[]): void {
  const callback = rest[rest.length - 1];
  if (typeof callback !== "function") throw new Error("literalLookup needs a callback");
  const all = Reflect.get(Object(rest.length > 1 ? rest[0] : {}), "all") === true;
  const family = isIP(host);
  const answer: readonly unknown[] =
    family === 0
      ? [new Error(`literalLookup refuses the name ${host}`)]
      : all
        ? [null, [{ address: host, family }]]
        : [null, host, family];
  Reflect.apply(callback, undefined, answer);
}

beforeAll(() => {
  Reflect.set(dns, "lookup", literalLookup);
});

afterAll(() => {
  Reflect.set(dns, "lookup", guardedLookup);
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((page) => page.close()));
});

const URL_SECRET = `https://example.invalid/checkout/${SENTINEL}-handoff-url?key=${SENTINEL}-k`;

interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

function send(
  page: HandoffPage,
  path: string,
  options: { readonly method?: string; readonly headers?: Readonly<Record<string, string>> } = {},
): Promise<Reply> {
  const [clientSide, serverSide] = duplexPair();
  page.server.emit("connection", serverSide);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        method: options.method ?? "GET",
        path,
        headers: { host: `127.0.0.1:${String(page.port)}`, ...options.headers },
        createConnection: () => clientSide,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on("error", reject);
    req.end(options.method === "POST" ? "" : undefined);
  });
}

async function setup(now: () => number = Date.now) {
  const vault = createHandoffVault();
  const page = await startHandoffPage({ vault, now });
  open.push(page);
  const handoff = vault.put(fakeContinueUrl(URL_SECRET), SHOP, "checkout");
  const link = page.offer(handoff, SHOP);
  if (link === undefined) throw new Error("no link");
  const path = new URL(link).pathname;
  const origin = `http://127.0.0.1:${String(page.port)}`;
  return { page, link, path, origin, vault };
}

describe("handoff links", () => {
  it("are loopback links with a 32-byte base64url token", async () => {
    const { link, page } = await setup();
    expect(link).toMatch(
      new RegExp(`^http://127\\.0\\.0\\.1:${String(page.port)}/handoff/[A-Za-z0-9_-]{43}$`),
    );
    expect(page.port).toBeGreaterThan(0);
  });

  it("GET shows the shop and a button, never the continue_url, with a strict CSP", async () => {
    const { page, path } = await setup();
    const reply = await send(page, path);
    expect(reply.status).toBe(200);
    expect(reply.body).toContain(SHOP);
    expect(reply.body).toContain('<form method="post">');
    expect(reply.body).not.toContain(SENTINEL);
    expect(reply.body).not.toMatch(/<script|<link|<img|https?:\/\//);
    expect(reply.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(reply.headers["cache-control"]).toBe("no-store");
    expect(reply.headers["referrer-policy"]).toBe("no-referrer");
    expect(JSON.stringify(reply.headers)).not.toContain(SENTINEL);
    // GET does not use the token up.
    expect((await send(page, path)).status).toBe(200);
  });

  it("POST from the page redirects once to the continue_url (single use)", async () => {
    const { page, path, origin } = await setup();
    const first = await send(page, path, { method: "POST", headers: { origin } });
    expect(first.status).toBe(303);
    expect(first.headers.location).toBe(URL_SECRET);
    expect(first.body).toBe("");
    const second = await send(page, path, { method: "POST", headers: { origin } });
    expect(second.status).toBe(404);
    expect(second.headers.location).toBeUndefined();
    expect((await send(page, path)).status).toBe(404);
  });

  it("refuses a POST with a wrong or missing Origin, and keeps the token", async () => {
    const { page, path, origin } = await setup();
    for (const headers of [
      {},
      { origin: "http://evil.example" },
      { origin: `http://localhost:${String(page.port)}` },
      { origin: `http://127.0.0.1:${String(page.port + 1)}` },
      { origin: "null" },
    ]) {
      const reply = await send(page, path, { method: "POST", headers });
      expect(reply.status).toBe(403);
      expect(reply.headers.location).toBeUndefined();
    }
    expect((await send(page, path, { method: "POST", headers: { origin } })).status).toBe(303);
  });

  it("refuses a non-loopback Host", async () => {
    const { page, path } = await setup();
    for (const host of ["evil.example", `evil.example:${String(page.port)}`, "127.0.0.1:1"]) {
      const reply = await send(page, path, { headers: { host } });
      expect(reply.status).toBe(403);
      expect(reply.body).not.toContain(SHOP);
    }
  });

  it("expires after 15 minutes", async () => {
    let now = 1_000_000;
    const { page, path, origin } = await setup(() => now);
    now += HANDOFF_TTL_MS - 1;
    expect((await send(page, path)).status).toBe(200);
    now += 1;
    expect((await send(page, path)).status).toBe(410);
    expect((await send(page, path, { method: "POST", headers: { origin } })).status).toBe(404);
  });

  it("answers 404 for unknown or malformed tokens and 405 for other methods", async () => {
    const { page, path } = await setup();
    expect((await send(page, `/handoff/${"A".repeat(43)}`)).status).toBe(404);
    expect((await send(page, "/handoff/short")).status).toBe(404);
    expect((await send(page, "/")).status).toBe(404);
    expect((await send(page, `${path}/x`)).status).toBe(404);
    expect((await send(page, path, { method: "PUT" })).status).toBe(405);
  });

  it("gives no link for a handoff the vault does not hold", async () => {
    const { page } = await setup();
    const other = createHandoffVault().put(fakeContinueUrl(URL_SECRET), SHOP, "cart");
    expect(page.offer(other, SHOP)).toBeUndefined();
  });

  it("closes its listener on shutdown", async () => {
    const vault = createHandoffVault();
    const page = await startHandoffPage({ vault });
    expect(page.server.listening).toBe(true);
    await page.close();
    expect(page.server.listening).toBe(false);
  });
});

describe("handoff links in tool results", () => {
  it("start_checkout and build_cart carry buyer_link with Tote's instruction, never the URL", async () => {
    const { tools, vault } = realTools();
    const page = await startHandoffPage({ vault });
    open.push(page);
    const { logger, lines } = memoryLogger();
    const client = await connect({ tools, vault, handoffPage: page, logger });
    await call(client, "search", { query: "shoes" });
    const cart = await call(client, "build_cart", {
      shop: SHOP,
      lines: [{ variantId: VARIANT_ID }],
    });
    const cartLink = at(cart.envelope, "buyer_link", "url");
    expect(typeof cartLink).toBe("string");
    expect(at(cart.envelope, "buyer_link", "instruction")).toBe(
      `Give the buyer this local link to open the cart: ${String(cartLink)}. Tote never pays.`,
    );
    const checkout = await call(client, "start_checkout", {
      cartRef: at(cart.envelope, "untrusted_data", "cartRef"),
    });
    const link = at(checkout.envelope, "buyer_link", "url");
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/handoff\/[A-Za-z0-9_-]{43}$/);
    expect(at(checkout.envelope, "buyer_link", "instruction")).toBe(
      `Give the buyer this local link to open the checkout: ${String(link)}. Tote never pays.`,
    );
    for (const raw of [cart.raw, checkout.raw, JSON.stringify(lines)]) {
      expect(raw).not.toContain(SENTINEL);
    }
    expect(JSON.stringify(lines)).not.toContain("/handoff/");
    // The link opens the escalation's continue_url.
    const reply = await send(page, new URL(String(link)).pathname, {
      method: "POST",
      headers: { origin: `http://127.0.0.1:${String(page.port)}` },
    });
    expect(reply.headers.location).toBe(CHECKOUT_URL);
  });

  it("does not use URL-mode elicitation, even when the client declares it", async () => {
    const { tools, vault } = realTools();
    const page = await startHandoffPage({ vault });
    open.push(page);
    const client = await connect({
      tools,
      vault,
      handoffPage: page,
      capabilities: { elicitation: { url: {} } },
    });
    let elicited = 0;
    client.fallbackRequestHandler = () => {
      elicited += 1;
      return Promise.resolve({ action: "decline" });
    };
    await call(client, "search", { query: "shoes" });
    const cart = await call(client, "build_cart", {
      shop: SHOP,
      lines: [{ variantId: VARIANT_ID }],
    });
    await call(client, "start_checkout", {
      cartRef: at(cart.envelope, "untrusted_data", "cartRef"),
    });
    expect(elicited).toBe(0);
  });
});
