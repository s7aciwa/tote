/** stdio transport: newline-delimited JSON-RPC over in-memory streams. */
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { McpServerError, startMcpServer, type McpServerOptions } from "../src/index.js";
import { startStdio } from "../src/start.js";
import { at, BUYER, realTools, SENTINEL, SHOP, VARIANT_ID } from "./helpers.js";

/** A host on the other end of two pipes. */
function pipes() {
  const input = new PassThrough();
  const output = new PassThrough();
  const pending = new Map<number, (message: unknown) => void>();
  let buffer = "";
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const message: unknown = JSON.parse(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      const id = at(message, "id");
      if (typeof id === "number") pending.get(id)?.(message);
      newline = buffer.indexOf("\n");
    }
  });
  let next = 1;
  const request = (method: string, params: unknown): Promise<unknown> => {
    const id = next++;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  };
  const notify = (method: string): void => {
    input.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
  };
  return { input, output, request, notify };
}

describe("stdio", () => {
  it("round-trips initialize, tools/list and tools/call", async () => {
    const { tools, vault } = realTools();
    const host = pipes();
    const handle = await startStdio({ tools, vault, buyerIp: BUYER }, host.input, host.output);
    const init = await host.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test-host", version: "0.0.0" },
    });
    expect(at(init, "result", "serverInfo", "name")).toBe("tote");
    host.notify("notifications/initialized");

    const list = await host.request("tools/list", {});
    expect(at(list, "result", "tools", 5, "name")).toBe("start_checkout");

    await host.request("tools/call", { name: "search", arguments: { query: "shoes" } });
    const cart = await host.request("tools/call", {
      name: "build_cart",
      arguments: { shop: SHOP, lines: [{ variantId: VARIANT_ID }] },
    });
    const text = at(cart, "result", "content", 0, "text");
    expect(typeof text).toBe("string");
    expect(at(JSON.parse(String(text)), "untrusted_data", "handoff")).toMatch(/^handoff_/);
    expect(JSON.stringify(cart)).not.toContain(SENTINEL);
    await handle.close();
  });
});

describe("startMcpServer options", () => {
  function options(): McpServerOptions {
    const { tools, vault } = realTools();
    return {
      transport: { kind: "stdio" },
      tools,
      vault,
      // Fresh objects, since the tests below mutate them.
      buyerIp: { kind: "none" },
      overridePolicy: { mode: "deny" },
    };
  }

  it("refuses any override policy but deny, even when the type is bypassed", async () => {
    const opts = options();
    Reflect.set(opts.overridePolicy, "mode", "ask_buyer");
    await expect(startMcpServer(opts)).rejects.toEqual(new McpServerError("invalid_options"));
  });

  it("refuses a buyer IP source other than configured or none", async () => {
    const opts = options();
    Reflect.set(opts.buyerIp, "kind", "peer");
    await expect(startMcpServer(opts)).rejects.toMatchObject({ code: "invalid_options" });
  });

  it("refuses an unknown transport kind", async () => {
    const opts = options();
    Reflect.set(opts.transport, "kind", "sse");
    await expect(startMcpServer(opts)).rejects.toMatchObject({ code: "invalid_options" });
  });
});
