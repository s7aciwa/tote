// Offline HTTP layer for adapter tests. Every request is answered from a script; nothing
// reaches the network (the core network guard also blocks globalThis.fetch).
import { parseSecret } from "@tote/core";
import type { Clock, Secret } from "@tote/core";
import type { ModelStepInput } from "../../src/index.js";

/** One recorded request. */
export interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

/** One scripted response. */
export interface ScriptedResponse {
  readonly status?: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

/** A fetch that answers from a script and records each request. */
export function scriptedFetch(script: readonly ScriptedResponse[]): {
  readonly fetch: typeof globalThis.fetch;
  readonly requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  let index = 0;
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const raw = typeof init?.body === "string" ? init.body : "";
    const body: unknown = raw === "" ? undefined : JSON.parse(raw);
    requests.push({ url, method: init?.method ?? "GET", headers, body });
    const next = script[index];
    index += 1;
    if (next === undefined) return Promise.reject(new Error("no scripted response left"));
    const text = typeof next.body === "string" ? next.body : JSON.stringify(next.body);
    return Promise.resolve(
      new Response(text, {
        status: next.status ?? 200,
        headers: { "content-type": "application/json", ...next.headers },
      }),
    );
  };
  return { fetch, requests };
}

/** A fake clock: sleep advances time at once and records the delay. */
export function fakeClock(start = Date.parse("2026-11-12T10:00:00Z")): {
  readonly clock: Clock;
  readonly sleeps: number[];
} {
  let now = start;
  const sleeps: number[] = [];
  return {
    sleeps,
    clock: {
      now: () => now,
      sleep: (ms, signal) => {
        if (signal?.aborted === true) return Promise.reject(new Error("aborted"));
        sleeps.push(ms);
        now += ms;
        return Promise.resolve();
      },
    },
  };
}

/** A test API key as a core Secret. Not a real key. */
export function testKey(value: string): Secret {
  const parsed = parseSecret(value);
  if (!parsed.ok) throw new Error("bad test key");
  return parsed.value;
}

/** Pricing used where the rate does not matter. */
export const PRICING = { inputUsdPerMTok: 2, outputUsdPerMTok: 10, source: "test" } as const;

/** A two-tool step input in the loop's own format. */
export function stepInput(messages: ModelStepInput["messages"]): ModelStepInput {
  return {
    system: "You are Tote.",
    messages,
    tools: [
      {
        name: "search",
        description: "Search the storefront catalog.",
        inputSchema: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
          additionalProperties: false,
        },
      },
      {
        name: "build_cart",
        description: "Create or replace the cart line items.",
        inputSchema: {
          type: "object",
          properties: { shop: { type: "string" } },
          required: ["shop"],
        },
      },
    ],
  };
}

/** A signal that never aborts. */
export const NEVER = new AbortController().signal;
