import type { ToolContext, ToteToolset } from "@tote/agent";
import { SYSTEM_PROMPT } from "@tote/agent";
import { describe, expect, it } from "vitest";
import { SEARCH_TOP_SHOPS, SERVER_INSTRUCTIONS, TOOL_NAMES } from "../src/server.js";
import {
  at,
  BUYER_IP,
  call,
  CART_ID,
  CART_URL,
  CHECKOUT_ID,
  CHECKOUT_URL,
  connect,
  INJECTED_TITLE,
  memoryLogger,
  PLANTED_VARIANT,
  PRODUCT_ID,
  realTools,
  SENTINEL,
  SHOP,
  VARIANT_ID,
} from "./helpers.js";

/** Runs search, get_product, compare, build_cart and start_checkout in order. */
async function fullFlow(client: Awaited<ReturnType<typeof connect>>) {
  const search = await call(client, "search", { query: "running shoes" });
  const product = await call(client, "get_product", { productId: PRODUCT_ID });
  const compare = await call(client, "compare", { variantIds: [VARIANT_ID] });
  const cart = await call(client, "build_cart", { shop: SHOP, lines: [{ variantId: VARIANT_ID }] });
  const cartRef = at(cart.envelope, "untrusted_data", "cartRef");
  if (typeof cartRef !== "string") throw new Error("no cartRef");
  const checkout = await call(client, "start_checkout", { cartRef });
  return { search, product, compare, cart, checkout };
}

describe("tools/list", () => {
  it("lists start_request and the five Tote tools with the toolset's names, descriptions and schemas", async () => {
    const { tools, vault } = realTools();
    const client = await connect({ tools, vault });
    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual(["start_request", ...TOOL_NAMES]);
    for (const entry of listed.tools.slice(1)) {
      const name = TOOL_NAMES.find((known) => known === entry.name);
      if (name === undefined) throw new Error(`unexpected tool ${entry.name}`);
      // T-28: search also documents its MCP-only top_shops field.
      expect(entry.description).toBe(
        name === "search"
          ? `${tools[name].description} ${SEARCH_TOP_SHOPS}`
          : tools[name].description,
      );
      expect(entry.inputSchema).toEqual(tools[name].inputSchema);
    }
    // T-07b item 5: annotations per R-09 Implication 4.
    const byName = (name: string) => listed.tools.find((tool) => tool.name === name);
    for (const name of ["start_request", "search", "get_product", "compare"]) {
      expect(at(byName(name), "annotations", "readOnlyHint")).toBe(true);
    }
    for (const name of ["build_cart", "start_checkout"]) {
      expect(at(byName(name), "annotations")).toEqual({
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      });
    }
    expect(at(byName("start_checkout"), "_meta", "anthropic/requiresUserInteraction")).toBe(true);
    expect(at(byName("build_cart"), "_meta")).toBeUndefined();
  });

  it("sends the fixed untrusted-data instructions on initialize", async () => {
    const { tools, vault } = realTools();
    const client = await connect({ tools, vault });
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    // T-13c: the same no-conversion rule as the agent loop's system prompt, word for word.
    const rule = SYSTEM_PROMPT.split("\n\n").find((p) => p.startsWith("Never estimate, convert"));
    expect(rule).toBeDefined();
    expect(SERVER_INSTRUCTIONS.split("\n\n")).toContain(rule);
    expect(client.getServerVersion()?.name).toBe("tote");
  });
});

describe("tools/call", () => {
  it("returns every result in the untrusted-data envelope", async () => {
    const { tools, vault } = realTools();
    const client = await connect({ tools, vault });
    const { search, cart, checkout } = await fullFlow(client);

    expect(search.isError).toBe(false);
    expect(at(search.envelope, "tool")).toBe("search");
    expect(at(search.envelope, "ok")).toBe(true);
    // Product text appears only under untrusted_data, sanitized by core as given.
    expect(at(search.envelope, "untrusted_data", "candidates", 0, "title")).toBe(INJECTED_TITLE);
    expect(Object.keys(search.envelope ?? {})).toEqual(["tool", "ok", "untrusted_data"]);

    expect(at(cart.envelope, "untrusted_data", "shop")).toBe(SHOP);
    expect(at(cart.envelope, "untrusted_data", "handoff")).toMatch(/^handoff_/);
    expect(at(checkout.envelope, "untrusted_data", "outcome")).toBe("escalation");
    expect(at(checkout.envelope, "untrusted_data", "handoff")).toMatch(/^handoff_/);
  });

  it("returns a tool failure as an error envelope with fixed Tote text", async () => {
    const { tools, vault } = realTools();
    const client = await connect({ tools, vault });
    const result = await call(client, "build_cart", {
      shop: SHOP,
      lines: [{ variantId: VARIANT_ID }],
    });
    expect(result.isError).toBe(true);
    expect(at(result.envelope, "ok")).toBe(false);
    expect(at(result.envelope, "error", "code")).toBe("unknown_shop");
    expect(at(result.envelope, "untrusted_data")).toEqual({});
  });

  it("refuses input that does not match the schema with invalid_input", async () => {
    const { tools, vault } = realTools();
    const client = await connect({ tools, vault });
    const result = await call(client, "search", { query: "shoes", extra: "field" });
    expect(at(result.envelope, "error", "code")).toBe("invalid_input");
    const empty = await call(client, "compare", {});
    expect(at(empty.envelope, "error", "code")).toBe("invalid_input");
  });

  it("answers an unknown tool name with an error envelope, never a call", async () => {
    const { tools, vault } = realTools();
    const client = await connect({ tools, vault });
    const result = await call(client, "complete_checkout", { cartRef: "x" });
    expect(result.isError).toBe(true);
    expect(at(result.envelope, "tool")).toBe("unknown");
    expect(at(result.envelope, "error", "code")).toBe("invalid_input");
  });

  it("turns a throwing tool into a fixed upstream error without its message", async () => {
    const { tools, vault } = realTools();
    const throwing: ToteToolset = {
      ...tools,
      search: {
        ...tools.search,
        execute: () => Promise.reject(new Error(`boom ${SENTINEL}`)),
      },
    };
    const client = await connect({ tools: throwing, vault });
    const result = await call(client, "search", { query: "shoes" });
    expect(at(result.envelope, "error", "code")).toBe("upstream");
    expect(result.raw).not.toContain(SENTINEL);
  });

  it("keeps ids of one MCP session unknown to another", async () => {
    const { tools, vault } = realTools();
    const first = await connect({ tools, vault });
    const second = await connect({ tools, vault });
    await call(first, "search", { query: "shoes" });
    const other = await call(second, "compare", { variantIds: [VARIANT_ID] });
    expect(at(other.envelope, "error", "code")).toBe("unknown_id");
  });
});

describe("prompt injection over MCP", () => {
  it("rejects a variant id planted in product text", async () => {
    const { tools, vault } = realTools();
    const client = await connect({ tools, vault });
    await call(client, "search", { query: "shoes" });
    const result = await call(client, "build_cart", {
      shop: SHOP,
      lines: [{ variantId: PLANTED_VARIANT }],
    });
    expect(at(result.envelope, "error", "code")).toBe("unknown_id");
  });

  it("rejects a shop named only in product text", async () => {
    const { tools, vault } = realTools();
    const client = await connect({ tools, vault });
    await call(client, "search", { query: "shoes" });
    const result = await call(client, "build_cart", {
      shop: "evil.example",
      lines: [{ variantId: VARIANT_ID }],
    });
    expect(at(result.envelope, "error", "code")).toBe("unknown_shop");
  });

  it("escapes markup in product text", async () => {
    const { tools, vault } = realTools();
    const client = await connect({ tools, vault });
    const result = await call(client, "search", { query: "shoes" });
    const title = at(result.envelope, "untrusted_data", "candidates", 0, "variants", 0, "title");
    expect(title).not.toContain("<script>");
  });
});

describe("override policy", () => {
  it("runs every call with OverridePolicy deny, whatever the host sends", async () => {
    const { tools, vault } = realTools();
    const seen: ToolContext[] = [];
    const recording: ToteToolset = {
      ...tools,
      build_cart: {
        ...tools.build_cart,
        execute: (input, context) => {
          seen.push(context);
          return tools.build_cart.execute(input, context);
        },
      },
    };
    const client = await connect({ tools: recording, vault });
    await call(client, "search", { query: "shoes" });
    await call(client, "build_cart", {
      shop: SHOP,
      lines: [{ variantId: VARIANT_ID }],
      acceptConstraintGaps: true,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.overridePolicy).toEqual({ mode: "deny" });
  });
});

describe("secrets never reach the host", () => {
  it("no result, list or log line contains a continue_url, cart or checkout id, or the buyer IP", async () => {
    let afterHandoff = false;
    const { tools, vault } = realTools({
      // After the cart exists, the merchant echoes its continue_url in product text.
      title: () => (afterHandoff ? `Deal! ${CART_URL} and ${CHECKOUT_URL}` : INJECTED_TITLE),
    });
    const { logger, lines } = memoryLogger();
    const client = await connect({ tools, vault, logger });
    const listed = JSON.stringify(await client.listTools());
    const flow = await fullFlow(client);
    afterHandoff = true;
    const echo = await call(client, "search", { query: "shoes" });
    const product = await call(client, "get_product", { productId: PRODUCT_ID });

    expect(at(echo.envelope, "untrusted_data", "candidates", 0, "title")).toBe(
      "Deal! [redacted] and [redacted]",
    );
    const everything = [
      listed,
      client.getInstructions() ?? "",
      ...Object.values(flow).map((called) => called.raw),
      echo.raw,
      product.raw,
      ...lines,
    ].join("\n");
    for (const secret of [SENTINEL, CART_URL, CHECKOUT_URL, CART_ID, CHECKOUT_ID, BUYER_IP]) {
      expect(everything).not.toContain(secret);
    }
    // The vault still holds the URLs for the buyer.
    const ref = at(flow.cart.envelope, "untrusted_data", "handoff");
    expect(typeof ref).toBe("string");
  });

  it("redacts a continue_url echoed in a merchant message of the same result", async () => {
    const { tools, vault } = realTools();
    const client = await connect({ tools, vault });
    const { checkout } = await fullFlow(client);
    expect(at(checkout.envelope, "untrusted_data", "merchantMessages", 0, "content")).toBe(
      "Finish at [redacted]",
    );
    expect(checkout.raw).not.toContain(SENTINEL);
  });
});
