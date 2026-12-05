// Offline tests of the real node:https poster: the request function is replaced by a fake
// that records options and lets the test drive socket, TLS and response events.
import { EventEmitter } from "node:events";
import type { RequestOptions } from "node:https";
import { describe, expect, it } from "vitest";
import { createPinnedPoster, type PinnedIncomingMessage, type PinnedPost } from "../src/https.js";
import { rejection } from "./helpers.js";

class FakeResponse extends EventEmitter {
  destroyed = false;
  constructor(
    readonly statusCode: number,
    readonly headers: Readonly<Record<string, string | string[] | undefined>>,
  ) {
    super();
  }
  destroy(): void {
    this.destroyed = true;
  }
}

class FakeRequest extends EventEmitter {
  body: string | undefined;
  end(body: string): void {
    this.body = body;
  }
}

interface Harness {
  readonly options: () => RequestOptions;
  readonly request: FakeRequest;
  readonly respond: (response: PinnedIncomingMessage) => void;
}

/** A poster over a fake request function, plus handles to drive it. */
function harness(): { poster: ReturnType<typeof createPinnedPoster>; get: () => Harness } {
  let captured: Harness | undefined;
  const poster = createPinnedPoster((options, onResponse) => {
    const request = new FakeRequest();
    captured = { options: () => options, request, respond: onResponse };
    return request;
  });
  return {
    poster,
    get: () => {
      if (captured === undefined) throw new Error("no request made");
      return captured;
    },
  };
}

function post(overrides: Partial<PinnedPost> = {}): PinnedPost {
  return {
    hostname: "shop.example.com",
    address: { address: "203.0.113.10", family: 4 },
    path: "/api/ucp/mcp",
    headers: { "content-type": "application/json" },
    body: '{"jsonrpc":"2.0"}',
    signal: new AbortController().signal,
    maxResponseBytes: 16,
    ...overrides,
  };
}

function lookupOf(options: RequestOptions): NonNullable<RequestOptions["lookup"]> {
  const lookup = options.lookup;
  if (lookup === undefined) throw new Error("no lookup");
  return lookup;
}

describe("node:https poster (createPinnedPoster)", () => {
  it("connects to the pinned address with the hostname as TLS server name and Host", async () => {
    const { poster, get } = harness();
    const signal = new AbortController().signal;
    const pending = poster(post({ signal }));
    const { options, request, respond } = get();
    expect(options()).toMatchObject({
      host: "shop.example.com",
      servername: "shop.example.com",
      port: 443,
      method: "POST",
      path: "/api/ucp/mcp",
      agent: false,
      signal,
      headers: {
        "content-type": "application/json",
        "user-agent": "tote",
        host: "shop.example.com",
        "content-length": "17",
      },
    });
    expect(request.body).toBe('{"jsonrpc":"2.0"}');

    const lookup = lookupOf(options());
    const single: unknown[] = [];
    lookup("evil.example", {}, (...args: unknown[]) => single.push(...args));
    expect(single).toEqual([null, "203.0.113.10", 4]);
    const all: unknown[] = [];
    lookup("evil.example", { all: true }, (...args: unknown[]) => all.push(...args));
    expect(all).toEqual([null, [{ address: "203.0.113.10", family: 4 }]]);

    const response = new FakeResponse(200, { "Retry-After": "3", "X-Multi": ["a", "b"] });
    respond(response);
    response.emit("data", Buffer.from("{}"));
    response.emit("end");
    await expect(pending).resolves.toEqual({
      status: 200,
      headers: { "retry-after": "3", "x-multi": "a, b" },
      text: "{}",
    });
  });

  it("caps the response body and destroys the stream", async () => {
    const { poster, get } = harness();
    const pending = poster(post({ maxResponseBytes: 16 }));
    const response = new FakeResponse(200, {});
    get().respond(response);
    response.emit("data", Buffer.alloc(10));
    response.emit("data", Buffer.alloc(10));
    expect(await rejection(pending)).toMatchObject({ code: "invalid_response" });
    expect(response.destroyed).toBe(true);
  });

  it("reports requestSent false for a failure before the TLS handshake", async () => {
    const { poster, get } = harness();
    const pending = poster(post());
    const { request } = get();
    request.emit("socket", new EventEmitter());
    request.emit("error", new Error("ECONNREFUSED"));
    expect(await rejection(pending)).toMatchObject({
      code: "network",
      requestSent: false,
      retryable: true,
    });
  });

  it("reports requestSent true for a failure after the TLS handshake", async () => {
    const { poster, get } = harness();
    const pending = poster(post());
    const { request } = get();
    const socket = new EventEmitter();
    request.emit("socket", socket);
    socket.emit("secureConnect");
    request.emit("error", new Error("ECONNRESET"));
    expect(await rejection(pending)).toMatchObject({ code: "network", requestSent: true });
  });

  it("maps an aborted signal to timeout and drops the Node error text", async () => {
    const { poster, get } = harness();
    const controller = new AbortController();
    const pending = poster(post({ signal: controller.signal }));
    controller.abort();
    get().request.emit("error", new Error("secret-bearing node error"));
    const error = await rejection(pending);
    expect(error).toMatchObject({ code: "timeout", requestSent: false });
    expect(String(error)).not.toContain("secret-bearing");
  });

  it("maps a response stream error after the handshake to requestSent true", async () => {
    const { poster, get } = harness();
    const pending = poster(post());
    const { request, respond } = get();
    const socket = new EventEmitter();
    request.emit("socket", socket);
    socket.emit("secureConnect");
    const response = new FakeResponse(200, {});
    respond(response);
    response.emit("error");
    expect(await rejection(pending)).toMatchObject({ code: "network", requestSent: true });
  });
});
