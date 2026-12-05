/**
 * Loopback HTTP transport. Requests go over an in-process stream pair handed to the
 * node:http server as a connection, so no socket connects and the guard on TCP connects
 * stays on.
 *
 * node:net calls dns.lookup in listen() even for an IP literal, and the network guard
 * makes dns.lookup throw. While this file runs, dns.lookup is a stub that answers IP
 * literals with themselves and throws for every name, so no lookup reaches a resolver.
 * The guard's own function is put back after the file.
 */
import dns from "node:dns";
import { request } from "node:http";
import { isIP } from "node:net";
import { duplexPair } from "node:stream";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServerError, startMcpServer } from "../src/index.js";
import {
  MAX_BODY_BYTES,
  requestAllowed,
  startLoopbackHttp,
  type LoopbackHttpServer,
} from "../src/http.js";
import { BUYER, realTools, SENTINEL } from "./helpers.js";

const open: LoopbackHttpServer[] = [];
const guardedLookup: unknown = Reflect.get(dns, "lookup");

/**
 * dns.lookup for IP literals only, in both call forms: (host, callback) and
 * (host, options, callback). listen() passes { all: true } and expects a list.
 */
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
  await Promise.all(open.splice(0).map((server) => server.close()));
});

async function start(): Promise<LoopbackHttpServer> {
  const { tools, vault } = realTools();
  const server = await startLoopbackHttp({ tools, vault, buyerIp: BUYER }, "127.0.0.1", 0);
  open.push(server);
  return server;
}

interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

/** Sends one HTTP request to the server over a stream pair. */
function send(
  target: LoopbackHttpServer,
  options: {
    readonly method?: string;
    readonly path?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body?: string;
  },
): Promise<Reply> {
  const [clientSide, serverSide] = duplexPair();
  target.server.emit("connection", serverSide);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        method: options.method ?? "POST",
        path: options.path ?? "/mcp",
        headers: {
          host: `127.0.0.1:${String(target.port)}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...options.headers,
        },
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
    req.end(options.body);
  });
}

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-host", version: "0.0.0" },
  },
});

/** The JSON-RPC messages in an SSE or JSON response body. */
function messages(body: string): unknown[] {
  const data = body
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice("data: ".length));
  const parts = data.length > 0 ? data : [body];
  return parts.map((part): unknown => JSON.parse(part));
}

describe("binding", () => {
  it("binds 127.0.0.1 only", async () => {
    const server = await start();
    const address = server.server.address();
    expect(typeof address === "object" && address !== null ? address.address : address).toBe(
      "127.0.0.1",
    );
    expect(server.port).toBeGreaterThan(0);
  });

  it.each(["0.0.0.0", "::", "192.168.1.10", "8.8.8.8", "localhost", "127.0.0.2", ""])(
    "refuses to bind %j",
    async (host) => {
      const { tools, vault } = realTools();
      await expect(startLoopbackHttp({ tools, vault, buyerIp: BUYER }, host, 0)).rejects.toEqual(
        new McpServerError("host_not_loopback"),
      );
    },
  );

  it("refuses a non-loopback host through startMcpServer even when the type is bypassed", async () => {
    const { tools, vault } = realTools();
    const transport = { kind: "http", host: "127.0.0.1", port: 0 } as const;
    Reflect.set(transport, "host", "0.0.0.0");
    await expect(
      startMcpServer({ transport, tools, vault, buyerIp: BUYER, overridePolicy: { mode: "deny" } }),
    ).rejects.toMatchObject({ code: "host_not_loopback" });
  });

  it.each([-1, 65536, 1.5, Number.NaN])("refuses port %j", async (port) => {
    const { tools, vault } = realTools();
    await expect(
      startLoopbackHttp({ tools, vault, buyerIp: BUYER }, "127.0.0.1", port),
    ).rejects.toMatchObject({ code: "invalid_port" });
  });

  it("reports a port in use as listen_failed", async () => {
    const first = await start();
    const { tools, vault } = realTools();
    await expect(
      startLoopbackHttp({ tools, vault, buyerIp: BUYER }, "127.0.0.1", first.port),
    ).rejects.toMatchObject({ code: "listen_failed" });
  });
});

describe("requestAllowed", () => {
  it.each([
    [{ host: "127.0.0.1:8765" }, true],
    [{ host: "localhost:8765" }, true],
    [{ host: "[::1]:8765" }, true],
    [{ host: "LOCALHOST:8765", origin: "http://localhost:8765" }, true],
    [{ host: "127.0.0.1:8765", origin: "http://127.0.0.1:8765" }, true],
    [{}, false],
    [{ host: "evil.example:8765" }, false],
    [{ host: "127.0.0.1" }, false],
    [{ host: "127.0.0.1:9999" }, false],
    [{ host: "127.0.0.1:8765", origin: "http://evil.example" }, false],
    [{ host: "127.0.0.1:8765", origin: "https://127.0.0.1:8765" }, false],
    [{ host: "127.0.0.1:8765", origin: "http://127.0.0.1:8765.evil.example" }, false],
    [{ host: "127.0.0.1:8765", origin: "null" }, false],
  ])("%j allowed: %s", (headers, allowed) => {
    expect(requestAllowed(headers, 8765)).toBe(allowed);
  });
});

describe("requests", () => {
  it("initializes a session and lists the tools", async () => {
    const server = await start();
    const init = await send(server, { body: INITIALIZE });
    expect(init.status).toBe(200);
    const sessionId = init.headers["mcp-session-id"];
    expect(typeof sessionId).toBe("string");
    expect(messages(init.body)[0]).toMatchObject({
      id: 1,
      result: { serverInfo: { name: "tote" } },
    });

    const headers = { "mcp-session-id": String(sessionId), "mcp-protocol-version": "2025-06-18" };
    await send(server, {
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    const list = await send(server, {
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(list.status).toBe(200);
    expect(messages(list.body)[0]).toMatchObject({
      id: 2,
      result: {
        tools: [
          { name: "start_request" },
          { name: "search" },
          {},
          {},
          {},
          { name: "start_checkout" },
        ],
      },
    });
  });

  it("refuses a request whose Host header is not loopback (DNS rebinding)", async () => {
    const server = await start();
    const reply = await send(server, { headers: { host: "evil.example" }, body: INITIALIZE });
    expect(reply.status).toBe(403);
    expect(reply.headers["mcp-session-id"]).toBeUndefined();
  });

  it("refuses a request from a non-loopback Origin", async () => {
    const server = await start();
    const reply = await send(server, {
      headers: { origin: "http://evil.example" },
      body: INITIALIZE,
    });
    expect(reply.status).toBe(403);
  });

  it("serves only /mcp", async () => {
    const server = await start();
    expect((await send(server, { path: "/", body: INITIALIZE })).status).toBe(404);
  });

  it("refuses an unknown session id and a request without one", async () => {
    const server = await start();
    const unknown = await send(server, {
      headers: { "mcp-session-id": SENTINEL },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(unknown.status).toBe(404);
    expect(unknown.body).not.toContain(SENTINEL);
    const missing = await send(server, {
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    expect(missing.status).toBe(400);
  });

  it("refuses bodies over the size cap and bodies that are not JSON", async () => {
    const server = await start();
    const big = await send(server, { body: `"${"a".repeat(MAX_BODY_BYTES)}"` });
    expect(big.status).toBe(413);
    const bad = await send(server, { body: "{not json" });
    expect(bad.status).toBe(400);
  });
});
