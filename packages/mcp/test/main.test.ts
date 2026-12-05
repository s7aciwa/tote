import { describe, expect, it } from "vitest";
import { parseCommand, readConfig } from "../src/config.js";
import { McpServerError, type McpServerOptions } from "../src/index.js";
import { UcpError } from "@tote/core";
import { fakeProductId, fakeUcpClient } from "@tote/core/testing";
import { loggingClient, runMcp } from "../src/main.js";
import { BUYER_IP, fakeStore, memoryLogger } from "./helpers.js";

const PROFILE = "https://example.invalid/agent-profile.json";
const SECRET = "shpss_SENTINEL_client_secret_value";

describe("parseCommand", () => {
  it.each([
    [[], { kind: "stdio" }],
    [["--help"], { kind: "help" }],
    [["--http", "--port", "8765"], { kind: "http", host: "127.0.0.1", port: 8765 }],
    [["--http", "--port", "8765", "--host", "::1"], { kind: "http", host: "::1", port: 8765 }],
  ])("%j", (argv, command) => {
    expect(parseCommand(argv)).toEqual({ ok: true, value: command });
  });

  it.each([
    [["--http"]],
    [["--port", "8765"]],
    [["--http", "--port", "0"]],
    [["--http", "--port", "70000"]],
    [["--http", "--port", "12ab"]],
    [["--http", "--port", "8765", "--host", "0.0.0.0"]],
    [["--http", "--port", "8765", "--host", "localhost"]],
    [["--verbose"]],
    [["serve"]],
  ])("refuses %j", (argv) => {
    expect(parseCommand(argv).ok).toBe(false);
  });
});

describe("readConfig", () => {
  it("needs TOTE_AGENT_PROFILE_URL", () => {
    const config = readConfig({});
    expect(config.ok).toBe(false);
    if (!config.ok) expect(config.error.message).toContain("TOTE_AGENT_PROFILE_URL");
  });

  it("is Anonymous with buyer IP none without credentials", () => {
    expect(readConfig({ TOTE_AGENT_PROFILE_URL: PROFILE })).toEqual({
      ok: true,
      value: { auth: { tier: "anonymous" }, agentProfileUrl: PROFILE, buyerIp: { kind: "none" } },
    });
  });

  it("needs TOTE_BUYER_IP at the Token tier and never echoes the secret", () => {
    const config = readConfig({
      TOTE_AGENT_PROFILE_URL: PROFILE,
      SHOPIFY_CLIENT_ID: "id",
      SHOPIFY_CLIENT_SECRET: SECRET,
    });
    expect(config.ok).toBe(false);
    expect(JSON.stringify(config)).not.toContain(SECRET);
    if (!config.ok) expect(config.error.message).toContain("TOTE_BUYER_IP");
  });

  it("takes the buyer IP only from TOTE_BUYER_IP, as source configured", () => {
    const config = readConfig({
      TOTE_AGENT_PROFILE_URL: PROFILE,
      SHOPIFY_CLIENT_ID: "id",
      SHOPIFY_CLIENT_SECRET: SECRET,
      TOTE_BUYER_IP: BUYER_IP,
    });
    expect(config.ok && config.value.buyerIp.kind).toBe("configured");
    expect(config.ok && config.value.auth.tier).toBe("token");
  });

  it.each(["127.0.0.1", "10.0.0.5", "192.168.1.2", "::1", "not-an-ip"])(
    "refuses TOTE_BUYER_IP %s without echoing it",
    (ip) => {
      const config = readConfig({ TOTE_AGENT_PROFILE_URL: PROFILE, TOTE_BUYER_IP: ip });
      expect(config.ok).toBe(false);
      if (!config.ok) expect(config.error.message).not.toContain(ip);
    },
  );

  it("refuses one credential without the other", () => {
    expect(readConfig({ TOTE_AGENT_PROFILE_URL: PROFILE, SHOPIFY_CLIENT_ID: "id" }).ok).toBe(false);
    expect(readConfig({ TOTE_AGENT_PROFILE_URL: PROFILE, SHOPIFY_CLIENT_SECRET: SECRET }).ok).toBe(
      false,
    );
  });
});

function writer(): { write(text: string): void; text: () => string } {
  let out = "";
  return {
    write(text: string) {
      out += text;
    },
    text: () => out,
  };
}

describe("runMcp", () => {
  it("starts the server with deny, the configured buyer IP and one shared vault", async () => {
    const started: McpServerOptions[] = [];
    const stderr = writer();
    const run = await runMcp(["--http", "--port", "8765"], {
      env: { TOTE_AGENT_PROFILE_URL: PROFILE, TOTE_BUYER_IP: BUYER_IP },
      stdout: writer(),
      stderr,
      createClient: () => fakeStore(),
      start: (options) => {
        started.push(options);
        return Promise.resolve({ close: () => Promise.resolve() });
      },
    });
    expect(run.kind).toBe("serving");
    expect(started).toHaveLength(1);
    const options = started[0];
    expect(options?.overridePolicy).toEqual({ mode: "deny" });
    expect(options?.buyerIp.kind).toBe("configured");
    expect(options?.transport).toEqual({ kind: "http", host: "127.0.0.1", port: 8765 });
    expect(stderr.text()).not.toContain(BUYER_IP);
  });

  it("exits 2 on a configuration error and 0 on --help", async () => {
    const stderr = writer();
    const stdout = writer();
    expect(await runMcp([], { env: {}, stdout, stderr })).toEqual({ kind: "exit", code: 2 });
    expect(stderr.text()).toContain("TOTE_AGENT_PROFILE_URL");
    expect(await runMcp(["--help"], { env: {}, stdout, stderr })).toEqual({
      kind: "exit",
      code: 0,
    });
    expect(stdout.text()).toContain("Usage: tote-mcp");
  });

  it("exits 3 when the port cannot be bound", async () => {
    const stderr = writer();
    const run = await runMcp(["--http", "--port", "8765"], {
      env: { TOTE_AGENT_PROFILE_URL: PROFILE },
      stdout: writer(),
      stderr,
      createClient: () => fakeStore(),
      start: () => Promise.reject(new McpServerError("listen_failed")),
    });
    expect(run).toEqual({ kind: "exit", code: 3 });
    expect(stderr.text()).toContain("could not listen");
  });
});

describe("loggingClient (T-07b item 4)", () => {
  it("logs Shopify's error code on stderr, never server text, and rethrows unchanged", async () => {
    const { logger, lines } = memoryLogger();
    const thrown = new UcpError("http", { httpStatus: 422, serverCode: "profile_malformed" });
    const client = loggingClient(
      fakeUcpClient({ searchCatalog: () => Promise.reject(thrown) }, "token"),
      logger,
    );
    await expect(client.searchCatalog({ query: "x" })).rejects.toBe(thrown);
    expect(lines).toEqual(['shopify error {"code":"http","shopifyErrorCode":"profile_malformed"}']);
  });

  it("logs nothing for errors without a code or for success, and keeps the tier", async () => {
    const { logger, lines } = memoryLogger();
    const client = loggingClient(
      fakeUcpClient(
        {
          searchCatalog: () => Promise.resolve({ products: [] }),
          getProduct: () => Promise.reject(new UcpError("invalid_response")),
        },
        "token",
      ),
      logger,
    );
    expect(client.tier).toBe("token");
    await client.searchCatalog({ query: "x" });
    await expect(client.getProduct({ id: fakeProductId("gid://shopify/p/1") })).rejects.toThrow();
    expect(lines).toEqual([]);
  });
});
