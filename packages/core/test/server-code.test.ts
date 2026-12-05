// T-07b item 4: UcpError.serverCode keeps only Shopify's error.data.code token, from a 200
// with a JSON-RPC error and from a non-200 with a JSON-RPC body. No server text is kept.
import { describe, expect, it } from "vitest";
import { serverCodeOf, UcpError } from "../src/errors.js";
import type { UcpResponse } from "../src/index.js";
import { offlineClient } from "./helpers.js";

const TEXT = "Invalid content type text/plain SECRET-7714";

function rpcError(data: unknown, status = 200): UcpResponse {
  return {
    status,
    headers: {},
    body: { jsonrpc: "2.0", id: 1, error: { code: -32001, message: TEXT, data } },
  };
}

async function failure(response: UcpResponse): Promise<UcpError> {
  const { client } = offlineClient([response]);
  try {
    await client.searchCatalog({ query: "shoes" });
  } catch (error) {
    if (error instanceof UcpError) return error;
    throw error;
  }
  throw new Error("expected a UcpError");
}

describe("serverCode", () => {
  it("keeps a valid code from a 200 JSON-RPC error, and no server text", async () => {
    const error = await failure(rpcError({ code: "profile_malformed", content: TEXT }));
    expect(error.code).toBe("tool_error");
    expect(error.serverCode).toBe("profile_malformed");
    const rendered = `${error.message} ${error.hint} ${JSON.stringify(error)} ${String(error.stack)}`;
    expect(rendered).not.toContain("SECRET-7714");
    expect(rendered).not.toContain("Invalid content type");
  });

  it("keeps it from a non-200 with a JSON-RPC body (422) and survives withContext", async () => {
    const error = await failure(rpcError({ code: "profile_unreachable" }, 422));
    expect(error.httpStatus).toBe(422);
    expect(error.serverCode).toBe("profile_unreachable");
    expect(error.tool).toBe("search_catalog");
  });

  it("drops malformed codes and missing data", async () => {
    for (const data of [
      { code: "Profile_Malformed" },
      { code: "profile malformed" },
      { code: "1abc" },
      { code: "a".repeat(65) },
      { code: 42 },
      { code: "code\nwith newline" },
      { code: `x<script>` },
      "profile_malformed",
      null,
      undefined,
    ]) {
      const error = await failure(rpcError(data));
      expect(error.serverCode).toBeUndefined();
    }
    expect(serverCodeOf({ error: { data: { code: "a".repeat(64) } } })).toBe("a".repeat(64));
    expect(serverCodeOf("not an object")).toBeUndefined();
  });

  it("the constructor refuses a code that is not a plain token", () => {
    expect(new UcpError("http", { serverCode: "Bad Code" }).serverCode).toBeUndefined();
    expect(new UcpError("http", { serverCode: "ok_code" }).serverCode).toBe("ok_code");
  });
});
