// T-09d: --ships-to and TOTE_SHIPS_TO, withdrawn handoffs never printed, the size hint.
import { describe, expect, it } from "vitest";
import { fakeUntrustedText } from "@tote/core/testing";
import { NOTE_TEXT } from "../src/ask-output.js";
import { parseCommand } from "../src/args.js";
import { readAskConfig } from "../src/config.js";
import {
  ANON_ENV,
  BUYER_IP,
  CART_URL,
  CHECKOUT_URL,
  TOKEN_ENV,
  answerWithHandoff,
  at,
  call,
  cartFirst,
  checkoutLastCart,
  compareAll,
  final,
  lastData,
  lastErrorCode,
  runAsk,
  scriptedModel,
  searchBody,
  shopifyFixtures,
  wireVariant,
  type ScriptStep,
} from "./ask-helpers.js";
import type { UcpRequest, UcpResponse } from "@tote/core";

const REQUEST = "Trail running shoes in size 10 under 100.00 USD";
const search = call("search", { query: "trail running shoes" });

describe("--ships-to and TOTE_SHIPS_TO (T-09d C)", () => {
  it("adds a ship_to constraint and sends the country as search context", async () => {
    const { model, inputs } = scriptedModel([search, compareAll, final("Done.")]);
    const result = await runAsk([REQUEST, "--ships-to", "pl"], { model });
    expect(result.requests[0]?.tool).toBe("search_catalog");
    expect(JSON.stringify(result.requests[0]?.arguments)).toContain('"address_country":"PL"');
    expect(inputs[0]?.messages[0]?.content).toContain('{"kind":"ship_to","country":"PL"}');
    expect(result.stdout).toContain("ships to PL");
    // ship_to is deferred to the merchant (T-05e): the offer meets every other constraint.
    expect(result.stdout).toContain("satisfies_pending_shipping");
    expect(result.code).toBe(0);
  });

  it("reads TOTE_SHIPS_TO, and the flag wins over it", async () => {
    const env = { ...ANON_ENV, TOTE_SHIPS_TO: "DE" };
    const fromEnv = await runAsk([REQUEST], {
      model: scriptedModel([search, final("Done.")]).model,
      env,
    });
    expect(JSON.stringify(fromEnv.requests[0]?.arguments)).toContain('"address_country":"DE"');
    const fromFlag = await runAsk([REQUEST, "--ships-to", "PL"], {
      model: scriptedModel([search, final("Done.")]).model,
      env,
    });
    expect(JSON.stringify(fromFlag.requests[0]?.arguments)).toContain('"address_country":"PL"');
  });

  it("refuses an invalid country with exit 2, naming the source and never echoing it", async () => {
    const { model } = scriptedModel([]);
    const flag = await runAsk([REQUEST, "--ships-to", "Poland-x9"], { model });
    expect(flag.code).toBe(2);
    expect(flag.stderr).toMatch(/^tote: --ships-to is not an ISO 3166-1 alpha-2 country code\./);
    expect(flag.stderr).not.toContain("Poland-x9");
    expect(flag.requests).toHaveLength(0);
    const env = await runAsk([REQUEST], { model, env: { ...ANON_ENV, TOTE_SHIPS_TO: "ZZZ" } });
    expect(env.code).toBe(2);
    expect(env.stderr).toContain("TOTE_SHIPS_TO is not an ISO 3166-1 alpha-2 country code.");
  });

  it("is accepted by both commands, and readAskConfig parses it", () => {
    expect(parseCommand(["ask", "shoes", "--ships-to", "PL"]).ok).toBe(true);
    expect(parseCommand(["search", "shoes", "--ships-to", "PL"]).ok).toBe(true);
    const config = readAskConfig(ANON_ENV, { shipsTo: " pl " });
    expect(config.ok && config.value.shipTo).toBe("PL");
    const none = readAskConfig(ANON_ENV, {});
    expect(none.ok && none.value.shipTo).toBeUndefined();
  });
});

describe("withdrawn handoffs (T-09d D)", () => {
  it("never prints the cart link of a cart the store cannot deliver", async () => {
    const { model, inputs } = scriptedModel([
      search,
      compareAll,
      cartFirst("satisfies"),
      checkoutLastCart,
      answerWithHandoff,
    ]);
    const result = await runAsk([REQUEST, "--show-handoff"], {
      model,
      env: { ...TOKEN_ENV, TOTE_BUYER_IP: BUYER_IP },
      tier: "token",
      stdoutIsTty: true,
      checkoutMessages: [
        { code: "address_undeliverable", content: fakeUntrustedText("cannot deliver") },
      ],
    });
    expect(lastErrorCode(inputs[4] ?? fail())).toBe("undeliverable");
    expect(result.stdout).not.toContain(CART_URL);
    expect(result.stdout).not.toContain(CHECKOUT_URL);
    expect(result.stdout).not.toContain("t09b-cart");
    expect(result.stderr).toContain("the store cannot deliver one cart to your address");
    expect(result.stderr).not.toContain("t09b-cart");
  });

  it("still prints the checkout link when the checkout only needs an address", async () => {
    const { model, inputs } = scriptedModel([
      search,
      compareAll,
      cartFirst("satisfies"),
      checkoutLastCart,
      answerWithHandoff,
    ]);
    const result = await runAsk([REQUEST], {
      model,
      env: { ...TOKEN_ENV, TOTE_BUYER_IP: BUYER_IP },
      tier: "token",
      stdoutIsTty: true,
      checkoutMessages: [
        { code: "delivery_address_required", content: fakeUntrustedText("m1") },
        { code: "delivery_no_delivery_available", content: fakeUntrustedText("m2") },
      ],
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(CHECKOUT_URL);
    const envelope: unknown = JSON.parse(inputs[4]?.messages.at(-1)?.content ?? "{}");
    expect(String(at(envelope, "tote_note"))).toContain("ships-to stays deferred to the merchant");
  });
});

describe("size hint (T-09d E)", () => {
  it("suggests a size with its system, not a US format", () => {
    expect(NOTE_TEXT.size_unclear).toBe(
      'The size could not be read with certainty, so no size is checked. Write one size with its system, for example "size EU 43" or "UK 9".',
    );
  });
});

function fail(): never {
  throw new Error("missing step input");
}

describe("get_product with only messages (T-05d 5)", () => {
  /** shopifyFixtures, except get_product answers with merchant messages and no product. */
  function messagesOnly(request: UcpRequest): UcpResponse {
    if (request.tool === "get_product") {
      return {
        status: 200,
        headers: {},
        body: {
          jsonrpc: "2.0",
          id: 1,
          result: {
            structuredContent: {
              messages: [
                { type: "error", code: "synthetic", content: "x", severity: "unrecoverable" },
              ],
            },
          },
        },
      };
    }
    return shopifyFixtures()(request);
  }
  const getProduct: ScriptStep = (input) =>
    call("get_product", {
      productId: at(lastData(input), "candidates", 0, "productId"),
    })(input);

  it("exits by the run outcome, not 3, when an offer met every constraint", async () => {
    const { model, inputs } = scriptedModel([
      search,
      getProduct,
      (input) => compareAll({ ...input, messages: inputs[1]?.messages ?? input.messages }),
      final("Trail Runner Pro meets every constraint."),
    ]);
    const result = await runAsk([REQUEST], { model, fixtures: messagesOnly });
    expect(lastErrorCode(inputs[2] ?? fail())).toBe("product_unavailable");
    expect(result.code).toBe(0);
    // Only the progress line for the call; no failure reason and no exit 3.
    expect(result.stderr).not.toContain("get_product failed.");
  });

  it("exits 1 when no offer met every constraint", async () => {
    const { model } = scriptedModel([search, getProduct, final("Nothing fits.")]);
    const result = await runAsk([REQUEST], { model, fixtures: messagesOnly });
    expect(result.code).toBe(1);
  });
});

describe("ships-to deferred to the merchant (T-05e)", () => {
  it("a --ships-to run reaches build_cart and start_checkout and says delivery is confirmed at checkout", async () => {
    const { model, inputs } = scriptedModel([
      search,
      compareAll,
      cartFirst("satisfies_pending_shipping"),
      checkoutLastCart,
      answerWithHandoff,
    ]);
    const result = await runAsk([REQUEST, "--ships-to", "PL"], {
      model,
      env: { ...TOKEN_ENV, TOTE_BUYER_IP: BUYER_IP },
      tier: "token",
      stdoutIsTty: true,
    });
    expect(result.code).toBe(0);
    expect(result.requests.map((request) => request.tool)).toEqual([
      "search_catalog",
      "create_cart",
    ]);
    expect(result.checkouts).toHaveLength(1);
    expect(lastErrorCode(inputs[3] ?? fail())).toBeUndefined();
    expect(result.stdout).toContain("at checkout");
    expect(result.stdout).toContain(
      "Delivery to your country is confirmed by the merchant after you enter your address at checkout.",
    );
    expect(result.stdout).toContain(CHECKOUT_URL);
  });

  it("with --ships-to, address_undeliverable still drops the offer and prints no link", async () => {
    const { model, inputs } = scriptedModel([
      search,
      compareAll,
      cartFirst("satisfies_pending_shipping"),
      checkoutLastCart,
      answerWithHandoff,
    ]);
    const result = await runAsk([REQUEST, "--ships-to", "PL", "--show-handoff"], {
      model,
      env: { ...TOKEN_ENV, TOTE_BUYER_IP: BUYER_IP },
      tier: "token",
      stdoutIsTty: true,
      checkoutMessages: [
        { code: "address_undeliverable", content: fakeUntrustedText("cannot deliver") },
      ],
    });
    expect(lastErrorCode(inputs[4] ?? fail())).toBe("undeliverable");
    expect(result.stdout).not.toContain(CART_URL);
    expect(result.stdout).not.toContain(CHECKOUT_URL);
  });
});

describe("out_of_stock is a tool outcome, not a run failure (T-05f, T-09e)", () => {
  /** shopifyFixtures over search, except create_cart for variant 1001 is out of stock. */
  function outOfStock(searchResult: unknown = searchBody()) {
    const base = shopifyFixtures(searchResult);
    return (request: UcpRequest): UcpResponse => {
      const variant = at(request.arguments, "cart", "line_items", 0, "item", "id");
      if (request.tool !== "create_cart" || variant !== "gid://shopify/ProductVariant/1001") {
        return base(request);
      }
      return {
        status: 200,
        headers: {},
        body: {
          jsonrpc: "2.0",
          id: 1,
          result: {
            structuredContent: {
              id: "gid://shopify/Cart/cart_oos_cli_1",
              currency: "USD",
              line_items: [],
              messages: [{ type: "error", code: "merchandise_out_of_stock", content: "x" }],
            },
          },
        },
      };
    };
  }

  it("shows the offer as out of stock, last, and exits 1 when it was the only satisfying one", async () => {
    const { model, inputs } = scriptedModel([
      search,
      compareAll,
      cartFirst("satisfies"),
      final("That offer is out of stock."),
    ]);
    const result = await runAsk([REQUEST], { model, fixtures: outOfStock() });
    expect(lastErrorCode(inputs[3] ?? fail())).toBe("out_of_stock");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("no offer met every constraint");
    expect(result.stderr).not.toContain("build_cart failed.");
    expect(result.stdout).not.toContain("A cart could not be built");
    const rows = result.stdout.split("\n").filter((line) => line.includes("example-running"));
    expect(rows).toHaveLength(3);
    const last = rows.at(-1) ?? "";
    // The out-of-stock row keeps its constraint marks and sorts after violates.
    expect(last).toContain("out of stock");
    expect(last).toMatch(/out of stock\s+met\s+met/);
    expect(rows.slice(0, 2).every((row) => row.includes("violates"))).toBe(true);
    expect(result.stdout).not.toMatch(/\bsatisfies\b/);
  });

  it("exits 0 when another satisfying offer is in stock, and JSON keeps verdict plus outOfStock", async () => {
    const withSecond = searchBody();
    const products = at(withSecond, "result", "structuredContent", "products", 0, "variants");
    if (!Array.isArray(products)) throw new Error("no variants");
    products.push(wireVariant("1003", "Grey / 10", 8999, "10"));
    const { model } = scriptedModel([
      search,
      compareAll,
      cartFirst("satisfies"),
      final("The first offer is out of stock; the grey one fits."),
    ]);
    const text = await runAsk([REQUEST], { model, fixtures: outOfStock(withSecond) });
    expect(text.code).toBe(0);
    const rows = text.stdout.split("\n").filter((line) => line.includes("example-running"));
    expect(rows[0]).toContain("satisfies");
    expect(rows.at(-1)).toContain("out of stock");

    const again = scriptedModel([search, compareAll, cartFirst("satisfies"), final("done")]);
    const json = await runAsk([REQUEST, "--json"], {
      model: again.model,
      fixtures: outOfStock(withSecond),
    });
    const offers = at(JSON.parse(json.stdout), "offers");
    if (!Array.isArray(offers)) throw new Error("no offers");
    const flagged = offers.filter((offer) => at(offer, "outOfStock") === true);
    expect(flagged).toHaveLength(1);
    expect(at(flagged[0], "verdict")).toBe("satisfies");
    expect(at(offers.at(-1), "outOfStock")).toBe(true);
  });
});

describe("currency mismatch note (T-13b)", () => {
  const NOTE =
    "Note: Most offers are listed in USD, not PLN. Tote does not convert currencies, so the budget is not checked for them. Restate the budget in USD to check it.";

  it("names the listed currency when at least half the rows are unknown only for currency", async () => {
    // Offers are in USD. Size 10: two of three rows are unknown only because of currency.
    const { model } = scriptedModel([search, compareAll, final("Prices are in USD.")]);
    const result = await runAsk(["Trail running shoes in size 10 under 400.00 PLN"], { model });
    expect(result.stdout).toContain(NOTE);
    const json = await runAsk(["Trail running shoes in size 10 under 400.00 PLN", "--json"], {
      model: scriptedModel([search, compareAll, final("x")]).model,
    });
    expect(at(JSON.parse(json.stdout), "notes")).toContain(NOTE.slice("Note: ".length));
  });

  it("says nothing when fewer than half the rows are unknown only for currency", async () => {
    // Size 9: only one of three rows has its size met, so only one is currency-only.
    const { model } = scriptedModel([search, compareAll, final("x")]);
    const result = await runAsk(["Trail running shoes in size 9 under 400.00 PLN"], { model });
    expect(result.stdout).not.toContain("Tote does not convert currencies, so the budget");
  });

  it("says nothing when the budget is in the listed currency", async () => {
    const { model } = scriptedModel([search, compareAll, final("x")]);
    const result = await runAsk([REQUEST], { model });
    expect(result.stdout).not.toContain("Most offers are listed in");
  });
});
