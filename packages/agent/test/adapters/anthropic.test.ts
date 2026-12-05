import { describe, expect, it } from "vitest";
import { createAnthropicAdapter } from "../../src/adapters/index.js";
import type { OptedOutModelAdapter } from "../../src/index.js";
import { fakeClock, NEVER, PRICING, scriptedFetch, stepInput, testKey } from "./fake-http.js";

const KEY = "sk-ant-test-0001-not-a-real-key";

/** Messages API response with one tool_use block, shaped like the docs example. */
function toolUseResponse(extra: readonly unknown[] = []): unknown {
  return {
    id: "msg_01",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [
      ...extra,
      { type: "tool_use", id: "toolu_01", name: "search", input: { query: "trail shoes" } },
    ],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 1200, output_tokens: 300 },
  };
}

function textResponse(text: string, stopReason = "end_turn"): unknown {
  return {
    id: "msg_02",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 1500, output_tokens: 80 },
  };
}

function adapter(fetch: typeof globalThis.fetch, effort: "high" | "medium" = "high") {
  return createAnthropicAdapter({
    model: "claude-sonnet-5-5",
    apiKey: testKey(KEY),
    effort,
    pricing: PRICING,
    fetch,
    clock: fakeClock().clock,
  });
}

describe("Anthropic adapter", () => {
  it("is an OptedOutModelAdapter with a provider:model id", () => {
    const http = scriptedFetch([]);
    const model: OptedOutModelAdapter = adapter(http.fetch);
    expect(model.trainingOptOut).toBe("sent");
    expect(model.id).toBe("anthropic:claude-sonnet-5-5");
  });

  it("sends the methodology request shape and nothing else", async () => {
    const http = scriptedFetch([{ body: toolUseResponse() }]);
    await adapter(http.fetch).step(
      stepInput([{ role: "user", content: "Trail shoes, size 10" }]),
      NEVER,
    );
    expect(http.requests).toHaveLength(1);
    const request = http.requests[0];
    expect(request?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(request?.method).toBe("POST");
    expect(request?.headers["anthropic-version"]).toBe("2026-10-21");
    expect(request?.headers["x-api-key"]).toBe(KEY);
    // Added by @ai-sdk/anthropic 4.0.102 for any function tool on a model with structured
    // output support. The body sends no strict flag and no output_format, so it is inert.
    expect(request?.headers["anthropic-beta"]).toBe("structured-outputs-2025-11-13");
    expect(request?.body).toEqual({
      model: "claude-sonnet-5-5",
      max_tokens: 128000,
      output_config: { effort: "high" },
      system: [{ type: "text", text: "You are Tote." }],
      messages: [{ role: "user", content: [{ type: "text", text: "Trail shoes, size 10" }] }],
      tools: [
        {
          name: "search",
          description: "Search the storefront catalog.",
          input_schema: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"],
            additionalProperties: false,
          },
        },
        {
          name: "build_cart",
          description: "Create or replace the cart line items.",
          input_schema: {
            type: "object",
            properties: { shop: { type: "string" } },
            required: ["shop"],
          },
        },
      ],
    });
    const body = JSON.stringify(request?.body);
    for (const forbidden of ["temperature", "top_p", "top_k", "budget_tokens", "thinking"]) {
      expect(body).not.toContain(forbidden);
    }
  });

  it("sends effort medium for the Haiku preset", async () => {
    const http = scriptedFetch([{ body: toolUseResponse() }]);
    await adapter(http.fetch, "medium").step(stepInput([{ role: "user", content: "x" }]), NEVER);
    expect(http.requests[0]?.body).toMatchObject({ output_config: { effort: "medium" } });
  });

  it("parses a tool call with usage, time and cost", async () => {
    const http = scriptedFetch([{ body: toolUseResponse() }]);
    const output = await adapter(http.fetch).step(
      stepInput([{ role: "user", content: "x" }]),
      NEVER,
    );
    expect(output.type).toBe("tool_calls");
    if (output.type !== "tool_calls") return;
    expect(output.calls).toEqual([
      { id: "toolu_01", name: "search", input: { query: "trail shoes" } },
    ]);
    expect(output.usage).toEqual({ inputTokens: 1200, outputTokens: 300 });
    expect(output.metrics).toMatchObject({
      adapterId: "anthropic:claude-sonnet-5-5",
      attempts: 1,
      durationMs: 0,
      finishReason: "tool_use",
      tokens: { inputTokens: 1200, outputTokens: 300, reported: true },
      // 1200 * 2 / 1e6 + 300 * 10 / 1e6
      cost: { status: "computed", usd: 0.0054, source: "test" },
    });
  });

  it("returns final text on end_turn", async () => {
    const http = scriptedFetch([{ body: textResponse("No match under 100.00 USD.") }]);
    const output = await adapter(http.fetch).step(
      stepInput([{ role: "user", content: "x" }]),
      NEVER,
    );
    expect(output).toMatchObject({ type: "final", text: "No match under 100.00 USD." });
  });

  it("maps stop_reason max_tokens without a tool call to output_truncated", async () => {
    const http = scriptedFetch([{ body: textResponse("partial", "max_tokens") }]);
    await expect(
      adapter(http.fetch).step(stepInput([{ role: "user", content: "x" }]), NEVER),
    ).rejects.toMatchObject({ code: "output_truncated" });
  });

  it("resends the thinking block and its signature with the tool result", async () => {
    const thinking = { type: "thinking", thinking: "Search first.", signature: "sig-abc" };
    const http = scriptedFetch([
      { body: toolUseResponse([thinking]) },
      { body: textResponse("Done.") },
    ]);
    const model = adapter(http.fetch);
    const first = await model.step(stepInput([{ role: "user", content: "x" }]), NEVER);
    if (first.type !== "tool_calls") throw new Error("expected tool calls");
    await model.step(
      stepInput([
        { role: "user", content: "x" },
        { role: "assistant", content: "", toolCalls: first.calls },
        { role: "tool", toolCallId: "toolu_01", content: '{"tool":"search","ok":true}' },
      ]),
      NEVER,
    );
    expect(http.requests[1]?.body).toMatchObject({
      messages: [
        { role: "user" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Search first.", signature: "sig-abc" },
            { type: "tool_use", id: "toolu_01", name: "search", input: { query: "trail shoes" } },
          ],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_01",
              content: '{"tool":"search","ok":true}',
            },
          ],
        },
      ],
    });
  });
});
