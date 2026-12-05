import { describe, expect, it } from "vitest";
import { createGoogleAdapter, ModelAdapterError } from "../../src/adapters/index.js";
import type { GoogleAdapterConfig } from "../../src/adapters/index.js";
import { fakeClock, NEVER, PRICING, scriptedFetch, stepInput, testKey } from "./fake-http.js";

const KEY = "AIza-test-0003-not-a-real-key";

/** generateContent body with one functionCall part, shaped like the docs example. */
function functionCallResponse(finishReason = "STOP", extra: Record<string, unknown> = {}): unknown {
  return {
    candidates: [
      {
        content: {
          role: "model",
          parts: [
            {
              functionCall: { name: "search", args: { query: "trail shoes" } },
              thoughtSignature: "thought-sig-1",
            },
          ],
        },
        finishReason,
        index: 0,
        ...extra,
      },
    ],
    usageMetadata: {
      promptTokenCount: 3000,
      candidatesTokenCount: 100,
      thoughtsTokenCount: 600,
      totalTokenCount: 3700,
    },
    modelVersion: "gemini-3.8-flash",
  };
}

function textResponse(text: string): unknown {
  return {
    candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", index: 0 }],
    usageMetadata: { promptTokenCount: 3100, candidatesTokenCount: 20, totalTokenCount: 3120 },
    modelVersion: "gemini-3.8-flash",
  };
}

function config(fetch: typeof globalThis.fetch, model = "gemini-3.8-flash"): GoogleAdapterConfig {
  return {
    model,
    apiKey: testKey(KEY),
    tier: "paid",
    thinkingLevel: "medium",
    pricing: PRICING,
    fetch,
    clock: fakeClock().clock,
  };
}

describe("Google adapter", () => {
  it("sends thinkingLevel medium and no sampling fields", async () => {
    const http = scriptedFetch([{ body: functionCallResponse() }]);
    await createGoogleAdapter(config(http.fetch, "gemini-3.5-flash-lite")).step(
      stepInput([{ role: "user", content: "Trail shoes" }]),
      NEVER,
    );
    expect(http.requests).toHaveLength(1);
    const request = http.requests[0];
    expect(request?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
    );
    expect(request?.headers["x-goog-api-key"]).toBe(KEY);
    expect(request?.body).toEqual({
      generationConfig: { thinkingConfig: { thinkingLevel: "medium" } },
      contents: [{ role: "user", parts: [{ text: "Trail shoes" }] }],
      systemInstruction: { parts: [{ text: "You are Tote." }] },
      tools: [
        {
          functionDeclarations: [
            {
              name: "search",
              description: "Search the storefront catalog.",
              // The tool's JSON Schema, unchanged.
              parametersJsonSchema: {
                type: "object",
                properties: { query: { type: "string" } },
                required: ["query"],
                additionalProperties: false,
              },
            },
            {
              name: "build_cart",
              description: "Create or replace the cart line items.",
              parametersJsonSchema: {
                type: "object",
                properties: { shop: { type: "string" } },
                required: ["shop"],
              },
            },
          ],
        },
      ],
    });
    const text = JSON.stringify(request?.body);
    for (const forbidden of ["temperature", "topP", "topK", "thinkingBudget"]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it("counts thinking tokens as output", async () => {
    const http = scriptedFetch([{ body: functionCallResponse() }]);
    const output = await createGoogleAdapter(config(http.fetch)).step(
      stepInput([{ role: "user", content: "x" }]),
      NEVER,
    );
    expect(output).toMatchObject({
      type: "tool_calls",
      calls: [{ name: "search", input: { query: "trail shoes" } }],
      usage: { inputTokens: 3000, outputTokens: 700 },
      metrics: { adapterId: "google:gemini-3.8-flash", tokens: { reasoningTokens: 600 } },
    });
  });

  it("resends thoughtSignature with the function call", async () => {
    const http = scriptedFetch([{ body: functionCallResponse() }, { body: textResponse("Done.") }]);
    const model = createGoogleAdapter(config(http.fetch));
    const first = await model.step(stepInput([{ role: "user", content: "x" }]), NEVER);
    if (first.type !== "tool_calls") throw new Error("expected tool calls");
    const call = first.calls[0];
    if (call === undefined) throw new Error("expected one call");
    await model.step(
      stepInput([
        { role: "user", content: "x" },
        { role: "assistant", content: "", toolCalls: first.calls },
        { role: "tool", toolCallId: call.id, content: '{"tool":"search","ok":true}' },
      ]),
      NEVER,
    );
    expect(http.requests[1]?.body).toMatchObject({
      contents: [
        { role: "user" },
        {
          role: "model",
          parts: [
            {
              functionCall: { name: "search", args: { query: "trail shoes" } },
              thoughtSignature: "thought-sig-1",
            },
          ],
        },
        { role: "user", parts: [{ functionResponse: { name: "search" } }] },
      ],
    });
  });

  it("refuses an SDK continuation request: one HTTP request per step", async () => {
    const http = scriptedFetch([
      { body: functionCallResponse("CONTINUATION", { continuationToken: "cont-1" }) },
      { body: textResponse("second") },
    ]);
    const error: unknown = await createGoogleAdapter(config(http.fetch))
      .step(stepInput([{ role: "user", content: "x" }]), NEVER)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ModelAdapterError);
    expect(error).toMatchObject({ code: "unexpected_request" });
    expect(http.requests).toHaveLength(1);
  });

  it("is not built without the paid-tier statement", () => {
    const http = scriptedFetch([]);
    const untyped: Record<string, unknown> = { ...config(http.fetch) };
    delete untyped.tier;
    // A config from untyped input (for example a JSON file) without tier: "paid".
    const build = (input: Record<string, unknown>): void => {
      Reflect.apply(createGoogleAdapter, undefined, [input]);
    };
    expect(() => {
      build(untyped);
    }).toThrow(/tier: "paid"/);
    expect(() => {
      build({ ...untyped, tier: "free" });
    }).toThrow(ModelAdapterError);
  });
});
