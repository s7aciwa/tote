import { describe, expect, it } from "vitest";
import { createOpenAIAdapter } from "../../src/adapters/index.js";
import type { OpenAIReasoningEffort } from "../../src/adapters/index.js";
import { fakeClock, NEVER, PRICING, scriptedFetch, stepInput, testKey } from "./fake-http.js";

const KEY = "sk-openai-test-0002-not-a-real-key";

/** Responses API body with one function_call item, shaped like the docs example. */
function functionCallResponse(model: string, extra: readonly unknown[] = []): unknown {
  return {
    id: "resp_01",
    object: "response",
    created_at: 1762941600,
    status: "completed",
    model,
    output: [
      ...extra,
      {
        type: "function_call",
        id: "fc_01",
        call_id: "call_01",
        name: "search",
        arguments: '{"query":"trail shoes"}',
        status: "completed",
      },
    ],
    usage: {
      input_tokens: 2000,
      input_tokens_details: { cached_tokens: 500 },
      output_tokens: 400,
      output_tokens_details: { reasoning_tokens: 250 },
      total_tokens: 2400,
    },
  };
}

function messageResponse(model: string, text: string): unknown {
  return {
    id: "resp_02",
    object: "response",
    created_at: 1762941601,
    status: "completed",
    model,
    output: [
      {
        type: "message",
        id: "msg_01",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 2100,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens: 50,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 2150,
    },
  };
}

function adapter(fetch: typeof globalThis.fetch, model: string, effort: OpenAIReasoningEffort) {
  return createOpenAIAdapter({
    model,
    apiKey: testKey(KEY),
    reasoningEffort: effort,
    pricing: PRICING,
    fetch,
    clock: fakeClock().clock,
  });
}

const TOOLS = [
  {
    type: "function",
    name: "search",
    description: "Search the storefront catalog.",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
    // Sent by the SDK. Tote's schemas do not meet strict mode's rules, and the loop
    // validates tool input itself (ADR-001 decision 5).
    strict: false,
  },
  {
    type: "function",
    name: "build_cart",
    description: "Create or replace the cart line items.",
    parameters: { type: "object", properties: { shop: { type: "string" } }, required: ["shop"] },
    strict: false,
  },
];

describe("OpenAI adapter", () => {
  it("calls /v1/responses for gpt-6-luna with effort none and store false", async () => {
    const http = scriptedFetch([{ body: functionCallResponse("gpt-6-luna") }]);
    await adapter(http.fetch, "gpt-6-luna", "none").step(
      stepInput([{ role: "user", content: "Trail shoes" }]),
      NEVER,
    );
    expect(http.requests).toHaveLength(1);
    const request = http.requests[0];
    expect(request?.url).toBe("https://api.openai.com/v1/responses");
    expect(request?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(request?.body).toEqual({
      model: "gpt-6-luna",
      input: [
        { role: "developer", content: "You are Tote." },
        { role: "user", content: [{ type: "input_text", text: "Trail shoes" }] },
      ],
      store: false,
      // Added by the SDK whenever store is false on a reasoning model.
      include: ["reasoning.encrypted_content"],
      reasoning: { effort: "none" },
      tools: TOOLS,
    });
  });

  it("sends effort medium for gpt-6.1-sol and asks for encrypted reasoning, not a summary", async () => {
    const http = scriptedFetch([{ body: functionCallResponse("gpt-6.1-sol") }]);
    await adapter(http.fetch, "gpt-6.1-sol", "medium").step(
      stepInput([{ role: "user", content: "x" }]),
      NEVER,
    );
    const body = http.requests[0]?.body;
    expect(body).toMatchObject({
      model: "gpt-6.1-sol",
      store: false,
      reasoning: { effort: "medium" },
      // Added by the SDK when store is false, so reasoning can be resent statelessly.
      include: ["reasoning.encrypted_content"],
    });
    expect(body).not.toHaveProperty("reasoning.summary");
    const text = JSON.stringify(body);
    for (const forbidden of ["temperature", "top_p", "max_output_tokens", "previous_response_id"]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it("parses a function call with reasoning and cached token counts", async () => {
    const http = scriptedFetch([{ body: functionCallResponse("gpt-6.1-sol") }]);
    const output = await adapter(http.fetch, "gpt-6.1-sol", "medium").step(
      stepInput([{ role: "user", content: "x" }]),
      NEVER,
    );
    expect(output).toMatchObject({
      type: "tool_calls",
      calls: [{ id: "call_01", name: "search", input: { query: "trail shoes" } }],
      usage: { inputTokens: 2000, outputTokens: 400 },
      metrics: {
        adapterId: "openai:gpt-6.1-sol",
        tokens: { reasoningTokens: 250, cachedInputTokens: 500, reported: true },
        cost: { status: "computed", usd: 0.008 },
      },
    });
  });

  it("returns final text from an output message", async () => {
    const http = scriptedFetch([{ body: messageResponse("gpt-6-luna", "Nothing fits.") }]);
    const output = await adapter(http.fetch, "gpt-6-luna", "none").step(
      stepInput([{ role: "user", content: "x" }]),
      NEVER,
    );
    expect(output).toMatchObject({ type: "final", text: "Nothing fits." });
  });

  it("resends encrypted reasoning and the function call with its output", async () => {
    const reasoning = {
      type: "reasoning",
      id: "rs_01",
      encrypted_content: "enc-xyz",
      summary: [],
    };
    const http = scriptedFetch([
      { body: functionCallResponse("gpt-6.1-sol", [reasoning]) },
      { body: messageResponse("gpt-6.1-sol", "Done.") },
    ]);
    const model = adapter(http.fetch, "gpt-6.1-sol", "medium");
    const first = await model.step(stepInput([{ role: "user", content: "x" }]), NEVER);
    if (first.type !== "tool_calls") throw new Error("expected tool calls");
    await model.step(
      stepInput([
        { role: "user", content: "x" },
        { role: "assistant", content: "", toolCalls: first.calls },
        { role: "tool", toolCallId: "call_01", content: '{"tool":"search","ok":true}' },
      ]),
      NEVER,
    );
    expect(http.requests[1]?.body).toMatchObject({
      input: [
        { role: "developer" },
        { role: "user" },
        { type: "reasoning", encrypted_content: "enc-xyz" },
        { type: "function_call", call_id: "call_01", name: "search" },
        { type: "function_call_output", call_id: "call_01", output: '{"tool":"search","ok":true}' },
      ],
    });
  });
});
