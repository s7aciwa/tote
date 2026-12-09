/**
 * The MCP server must present tool results to the host model exactly as the agent loop
 * presents them to its own model (T-07 scope). The loop's serializer is not exported, so
 * this runs the same calls through runAgent with a scripted model and through the MCP
 * server, on the same fake store, and compares the envelopes. CartRefs and HandoffRefs are
 * random per session, so they are replaced by placeholders first.
 */
import {
  runAgent,
  DEFAULT_RUN_LIMITS,
  type ModelMessage,
  type ModelStepInput,
  type ModelStepOutput,
  type OptedOutModelAdapter,
} from "@tote/agent";
import { fakeBuyerIp } from "@tote/core/testing";
import { describe, expect, it } from "vitest";
import { at, BUYER_IP, call, connect, PRODUCT_ID, realTools, SHOP, VARIANT_ID } from "./helpers.js";

/** The tool calls both sides make, in order. start_checkout takes the cartRef it got. */
const CALLS: readonly (readonly [string, (cartRef: string) => Record<string, unknown>])[] = [
  ["search", () => ({ query: "running shoes" })],
  ["get_product", () => ({ productId: PRODUCT_ID })],
  ["compare", () => ({ variantIds: [VARIANT_ID] })],
  ["build_cart", () => ({ shop: SHOP, lines: [{ variantId: VARIANT_ID }] })],
  ["start_checkout", (cartRef) => ({ cartRef })],
  ["build_cart", () => ({ shop: "evil.example", lines: [{ variantId: VARIANT_ID }] })],
  ["search", () => ({ query: "x", unexpected: true })],
];

function normalize(envelope: string): string {
  return envelope
    .replace(/cart_[A-Za-z0-9_-]{22}/g, "<cartRef>")
    .replace(/handoff_[A-Za-z0-9_-]+/g, "<handoff>");
}

function cartRefIn(envelope: string): string {
  const value = at(JSON.parse(envelope), "untrusted_data", "cartRef");
  return typeof value === "string" ? value : "";
}

/** Envelopes the agent loop gives its model for CALLS, one call per step. */
async function loopEnvelopes(): Promise<string[]> {
  const { tools } = realTools();
  let cartRef = "";
  const seen: string[] = [];
  const step = (input: ModelStepInput): Promise<ModelStepOutput> => {
    const last: ModelMessage | undefined = input.messages[input.messages.length - 1];
    if (last?.role === "tool") {
      seen.push(last.content);
      if (cartRefIn(last.content) !== "") cartRef = cartRefIn(last.content);
    }
    const next = CALLS[seen.length];
    const usage = { inputTokens: 1, outputTokens: 1 };
    if (next === undefined) return Promise.resolve({ type: "final", text: "done", usage });
    const [name, args] = next;
    return Promise.resolve({
      type: "tool_calls",
      calls: [{ id: `c${String(seen.length)}`, name, input: args(cartRef) }],
      usage,
    });
  };
  const model: OptedOutModelAdapter = { id: "test:scripted", trainingOptOut: "sent", step };
  await runAgent({
    task: { prompt: "running shoes" },
    model,
    shopScope: { configuredShops: [], defaultSearchTarget: { kind: "global" } },
    tools,
    limits: DEFAULT_RUN_LIMITS,
    overridePolicy: { mode: "deny" },
    buyer: { ip: fakeBuyerIp(BUYER_IP) },
  });
  return seen;
}

/**
 * The envelope without untrusted_data.top_shops, the one field the MCP search result adds
 * for the host (T-28). The agent loop's model does not get it.
 */
function withoutTopShops(envelope: unknown): unknown {
  const data = at(envelope, "untrusted_data");
  if (typeof envelope !== "object" || envelope === null) return envelope;
  if (typeof data !== "object" || data === null || !("top_shops" in data)) return envelope;
  const rest = Object.fromEntries(Object.entries(data).filter(([key]) => key !== "top_shops"));
  return { ...envelope, untrusted_data: rest };
}

/** Envelopes the MCP server returns for CALLS. */
async function mcpEnvelopes(): Promise<string[]> {
  const { tools, vault } = realTools();
  const client = await connect({ tools, vault });
  let cartRef = "";
  const seen: string[] = [];
  for (const [name, args] of CALLS) {
    const result = await call(client, name, args(cartRef));
    const text = JSON.stringify(withoutTopShops(result.envelope));
    if (cartRefIn(text) !== "") cartRef = cartRefIn(text);
    seen.push(text);
  }
  return seen;
}

describe("envelope parity with the agent loop", () => {
  it("gives the host model the same envelopes the loop gives its model", async () => {
    const loop = await loopEnvelopes();
    const mcp = await mcpEnvelopes();
    expect(loop).toHaveLength(CALLS.length);
    expect(mcp.map(normalize)).toEqual(loop.map(normalize));
    // The flow reached a handoff on both sides, so the comparison covers every tool.
    expect(loop[4]).toContain('"outcome":"escalation"');
  });
});
