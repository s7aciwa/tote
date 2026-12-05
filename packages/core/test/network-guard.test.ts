import { lookup } from "node:dns/promises";
import net from "node:net";
import { describe, expect, it } from "vitest";
import { UcpError } from "../src/errors.js";
import { systemResolver } from "../src/https.js";
import { createHttpTransport } from "../src/transport.js";
import { NetworkBlockedError } from "./setup/network-guard.js";

describe("network guard (ADR-001 decision 10)", () => {
  it("makes global fetch fail", async () => {
    await expect(fetch("https://catalog.shopify.com/api/ucp/mcp")).rejects.toBeInstanceOf(
      NetworkBlockedError,
    );
  });

  it("makes TCP connects and DNS lookups fail", async () => {
    expect(() => net.connect(443, "example.com")).toThrow(NetworkBlockedError);
    await expect(lookup("example.com")).rejects.toBeInstanceOf(NetworkBlockedError);
    await expect(systemResolver("example.com")).rejects.toBeInstanceOf(NetworkBlockedError);
  });

  it("stops the real HTTP transport before any connection", async () => {
    const transport = createHttpTransport();
    const error: unknown = await transport
      .send(
        {
          endpoint: { kind: "global-catalog" },
          tool: "search_catalog",
          arguments: {},
          headers: {},
        },
        AbortSignal.timeout(1000),
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UcpError);
    expect(field(error, "code")).toBe("network");
    expect(field(error, "requestSent")).toBe(false);
  });
});

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}
