import { describe, expectTypeOf, it } from "vitest";
import type { McpServerOptions, McpServerTransport } from "../src/index.js";

describe("@tote/mcp public types", () => {
  it("HTTP transport binds to loopback only", () => {
    expectTypeOf<Extract<McpServerTransport, { kind: "http" }>["host"]>().toEqualTypeOf<
      "127.0.0.1" | "::1"
    >();
  });

  it("the host model can never approve a constraint override", () => {
    expectTypeOf<McpServerOptions["overridePolicy"]["mode"]>().toEqualTypeOf<"deny">();
  });
});
