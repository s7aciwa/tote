// continue_url leak test (ADR-001 decision 7): a cart carrying the URL as a field, inside a
// copy of the response text and inside merchant messages. The URL must never appear in
// model input, events, the run result or anything written to stdout or stderr.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHandoffVault, UcpError } from "@tote/core";
import { fakeContinueUrl, fakeUcpClient, fakeUntrustedText } from "@tote/core/testing";
import { createToteTools, runAgent } from "../src/index.js";
import {
  at,
  calls,
  cartFrom,
  final,
  lastEnvelopes,
  modelText,
  money,
  product,
  runOptions,
  scriptedModel,
  SHOP,
  variant,
  type ScriptStep,
} from "./helpers.js";

const SECRET_PART = "leak-7f3a9c";
const URL_TEXT = `https://example.invalid/continue/${SECRET_PART}?key=abc123`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("continue_url never leaves the vault", () => {
  it("field, response-text copy and merchant messages: none reach the model or the logs", async () => {
    const url = fakeContinueUrl(URL_TEXT);
    const first = variant({ id: "1", shop: SHOP, price: money("10.00", "USD") });
    const second = variant({ id: "2", shop: SHOP, price: money("12.00", "USD") });
    const third = variant({ id: "3", shop: SHOP, price: money("8.00", "USD") });
    let cartCalls = 0;
    const ucp = fakeUcpClient({
      searchCatalog: () =>
        Promise.resolve({
          // One product per variant: a multi-item session takes one variant per product.
          products: [first, second, third].map((each, index) =>
            product({ id: String(index + 801), variants: [each] }),
          ),
        }),
      createCart: (shop, input) => {
        cartCalls += 1;
        if (cartCalls === 1) {
          return Promise.resolve(
            cartFrom(shop, input, {
              continueUrl: url,
              // A successful build_cart does not forward cart messages to the model at all;
              // the "Finish here" assertion below checks that, independent of redaction.
              messages: [
                { code: "info", content: fakeUntrustedText(`Finish here: ${URL_TEXT}`) },
                // What a result.content[].text copy of the cart object would carry.
                {
                  code: "content_text",
                  content: fakeUntrustedText(JSON.stringify({ continue_url: URL_TEXT })),
                },
              ],
            }),
          );
        }
        return Promise.reject(
          new UcpError("tool_error", {
            merchantMessages: [
              { code: "warning", content: fakeUntrustedText(`Use the existing cart ${URL_TEXT}`) },
            ],
          }),
        );
      },
    });
    const vault = createHandoffVault();
    const tools = createToteTools({ ucp, vault });
    const handoff: ScriptStep = (input) => {
      const ref = at(lastEnvelopes(input)[0], "untrusted_data", "handoff");
      return final(`Your cart is ready: ${typeof ref === "string" ? ref : "none"}`)(input);
    };
    const { model, inputs } = scriptedModel([
      calls(["search", { query: "socks" }]),
      // Two lines of the buyer's 3 items, so the second build_cart still fits (1 line left).
      calls([
        "build_cart",
        {
          shop: SHOP,
          lines: [
            { variantId: first.id, quantity: 1 },
            { variantId: second.id, quantity: 1 },
          ],
        },
      ]),
      calls(["build_cart", { shop: SHOP, lines: [{ variantId: third.id, quantity: 1 }] }]),
      handoff,
    ]);
    const stdout = vi.spyOn(process.stdout, "write");
    const stderr = vi.spyOn(process.stderr, "write");
    const options = runOptions(model, tools, {
      task: { prompt: "Find socks, gloves and a hat, quantity 1 each" },
    });
    const result = await runAgent(options);

    const captured = [
      modelText(inputs),
      JSON.stringify(options.events),
      JSON.stringify(result),
      JSON.stringify(stdout.mock.calls),
      JSON.stringify(stderr.mock.calls),
    ].join("\n");
    expect(captured).not.toContain(SECRET_PART);
    expect(captured).not.toContain("Finish here");
    expect(captured).not.toContain("content_text");
    expect(captured).not.toContain("abc123");

    // The merchant wording itself still reached the model, redacted, under untrusted_data.
    const [failed] = lastEnvelopes(inputs[3] ?? { system: "", messages: [], tools: [] });
    expect(at(failed, "untrusted_data", "merchantMessages", 0, "content")).toBe(
      "Use the existing cart [redacted]",
    );

    // The buyer still gets the URL, through the vault only.
    expect(result.outcome).toBe("handoff_ready");
    const [ref] = result.handoffs;
    if (ref === undefined) throw new Error("no handoff");
    expect(vault.resolve(ref)?.reveal()).toBe(URL_TEXT);
    expect(result.carts).toMatchObject([{ hasHandoff: true, lineCount: 2 }]);
  });
});
