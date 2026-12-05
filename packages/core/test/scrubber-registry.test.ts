// T-06c after critic review (internal T-06c critic review, finding 1, lead decision): the
// scrubber registry never removes a value, registerUrlSecret registers a fixed set, and a
// full registry fails closed. Its own file, because the last tests fill the registry, and
// the tests run in order on one registry. Fake values only.
import { beforeAll, describe, expect, it } from "vitest";
import { parseCheckoutResult } from "../src/commerce.js";
import { parseCartId } from "../src/index.js";
import { parseBuyerIp, parseCartId as parseCart } from "../src/parsers.js";
import {
  MAX_QUERY_VALUES,
  MAX_REGISTERED_VALUES,
  registerSecretValue,
  registerUrlSecret,
  registeredValueCount,
  scrubString,
} from "../src/redacted.js";
import { fakeShopDomain } from "../src/testing.js";
import { sanitizeAndScrub } from "../src/untrusted.js";
import { rejection, rpcResult, thrown, tokenClient } from "./helpers.js";

const SHOP = fakeShopDomain("shop.example.com");
const TOKEN = "access-token-secret-7701";
const BUYER_URL = "https://shop.example.com/checkouts/cn/buyer-secret-7702";
const ATTACK_BASE = "https://shop.example.com/checkouts/cn/attack-secret-7703";

/** The critic's flood: 10,000 query values of 10 characters each. */
function floodUrl(base: string): string {
  const params = Array.from({ length: 10_000 }, (_, i) => `p${i}=${String(i).padStart(10, "0")}`);
  return `${base}?${params.join("&")}`;
}

const nestedBody = (continueUrl: string, id: string) => ({
  id,
  status: "incomplete",
  currency: "USD",
  continue_url: continueUrl,
  line_items: [
    {
      id: "line-1",
      quantity: 1,
      item: { id: "gid://shopify/ProductVariant/1", price: 100 },
      line_items: [{ id: "line-nest", quantity: 100 }],
    },
  ],
});

/** Fills the registry with filler values up to a count. */
function fillTo(count: number, tag: string): void {
  for (let i = 0; registeredValueCount() < count; i += 1) {
    registerSecretValue(`filler-${tag}-${String(i).padStart(6, "0")}`);
  }
}

describe("finding 1: a query flood does not unscrub earlier secrets", () => {
  it("variant 1, cold registry: the flood body throws and earlier secrets stay redacted", () => {
    registerSecretValue(TOKEN);
    registerUrlSecret(BUYER_URL);
    const before = registeredValueCount();
    const error = thrown(() =>
      parseCheckoutResult(
        nestedBody(floodUrl(ATTACK_BASE), "gid://shopify/Checkout/flood1"),
        SHOP,
        undefined,
        undefined,
        undefined,
      ),
    );
    expect(error).toMatchObject({
      code: "invalid_response",
      message: "A line item has nested line_items.",
    });
    // URL, origin plus path, segment, 32 query values (written equals decoded here), id.
    expect(registeredValueCount() - before).toBeLessThanOrEqual(5 + 2 * MAX_QUERY_VALUES + 1);
    const seen = sanitizeAndScrub(`seen ${TOKEN} ${BUYER_URL} ${ATTACK_BASE}`, "title");
    expect(seen).toBe("seen [redacted] [redacted] [redacted]");
  });

  it("variant 2, registry at 3,076: the parse succeeds and the message is redacted", () => {
    fillTo(3_076, "v2");
    const attack = "https://shop.example.com/checkouts/cn/attack-secret-7704";
    const { checkout } = parseCheckoutResult(
      {
        id: "gid://shopify/Checkout/flood2?key=flood-checkout-key-7705",
        status: "incomplete",
        currency: "USD",
        continue_url: floodUrl(attack),
        messages: [
          {
            code: "info",
            content: `${TOKEN} ${BUYER_URL} ${attack} attack-secret-7704 flood-checkout-key-7705`,
          },
        ],
      },
      SHOP,
      undefined,
      undefined,
      undefined,
    );
    expect(checkout.messages).toHaveLength(1);
    expect(scrubString(`${TOKEN} ${BUYER_URL} ${attack} attack-secret-7704`)).toBe(
      "[redacted] [redacted] [redacted] [redacted]",
    );
    expect(registeredValueCount()).toBeLessThan(3_076 + 5 + 2 * MAX_QUERY_VALUES + 2);
  });

  it("registers only the first 32 query values of a URL", () => {
    const values = Array.from(
      { length: 40 },
      (_, i) => `q${i}=qvalue-${String(i).padStart(4, "0")}`,
    );
    registerUrlSecret(`https://shop.example.com/checkouts/cn/many-7706?${values.join("&")}`);
    expect(scrubString("qvalue-0031")).toBe("[redacted]");
    expect(scrubString("qvalue-0032")).toBe("qvalue-0032");
  });

  it("registers the '+' and the space spelling of a query value as one of the 32", () => {
    registerUrlSecret("https://shop.example.com/checkouts/cn/plus-7707?key=k+plus+secret+7707");
    expect(scrubString("k+plus+secret+7707 and k plus secret 7707")).toBe(
      "[redacted] and [redacted]",
    );
  });

  it("re-registering a value does not grow the registry", () => {
    registerSecretValue("repeat-secret-7708");
    const before = registeredValueCount();
    registerSecretValue("repeat-secret-7708");
    registerUrlSecret(BUYER_URL);
    expect(registeredValueCount()).toBe(before);
  });

  it("sees a value registered after an earlier scrub, longest first", () => {
    registerSecretValue("prefix-secret-7709");
    expect(scrubString("a prefix-secret-7709 b")).toBe("a [redacted] b");
    registerSecretValue("prefix-secret-7709-and-more");
    expect(scrubString("a prefix-secret-7709-and-more b")).toBe("a [redacted] b");
  });
});

describe("a full registry fails closed and keeps every value", () => {
  const BUYER = { buyer: { ip: parseBuyerIp("8.8.8.8") } };
  const CART = parseCart("gid://shopify/Cart/cart_full7714");
  const warm = tokenClient([
    rpcResult({ id: "gid://shopify/Checkout/warm7714", status: "incomplete" }),
    rpcResult(
      nestedBody(
        "https://shop.example.com/checkouts/cn/full-secret-7714",
        "gid://shopify/Checkout/full7714?key=full-key-7714",
      ),
    ),
  ]);

  // The first call registers the client secret, access token, buyer ip and checkout id while
  // there is room; the second call, below, runs with the registry full.
  beforeAll(async () => {
    await warm.client.createCheckout(SHOP, { cartId: CART }, BUYER);
  });

  it("refuses a continue_url whose set does not fit, registering none of it", () => {
    fillTo(MAX_REGISTERED_VALUES - 2, "full");
    const before = registeredValueCount();
    const url = "https://shop.example.com/checkouts/cn/late-secret-7710?key=late-key-7710";
    const error = thrown(() =>
      parseCheckoutResult(
        { id: "gid://shopify/Checkout/late", status: "incomplete", continue_url: url },
        SHOP,
        undefined,
        undefined,
        undefined,
      ),
    );
    expect(error).toMatchObject({ code: "invalid_response" });
    expect(String(error)).not.toContain("late-secret-7710");
    expect(registeredValueCount()).toBe(before);
    expect(scrubString("late-key-7710")).toBe("late-key-7710");
  });

  it("still redacts the first values ever registered", () => {
    expect(scrubString(`${TOKEN} ${BUYER_URL}`)).toBe("[redacted] [redacted]");
    expect(scrubString("filler-v2-000010")).toBe("[redacted]");
  });

  it("takes values that fit, then refuses one more, removing nothing", () => {
    registerSecretValue("last-fit-7711a");
    registerSecretValue("last-fit-7711b");
    expect(registeredValueCount()).toBe(MAX_REGISTERED_VALUES);
    expect(thrown(() => registerSecretValue("one-too-many-7712"))).toMatchObject({
      code: "invalid_response",
    });
    registerSecretValue("last-fit-7711a"); // known: no error
    expect(registeredValueCount()).toBe(MAX_REGISTERED_VALUES);
    expect(scrubString("last-fit-7711a filler-full-000100")).toBe("[redacted] [redacted]");
  });

  it("the public parser returns a ParseError instead of throwing", () => {
    const parsed = parseCartId("gid://shopify/Cart/cart_full7713?key=full-key-7713");
    expect(parsed.ok).toBe(false);
  });

  it("createCheckout fails with invalid_response, sends no cancel and leaks nothing", async () => {
    expect(registeredValueCount()).toBe(MAX_REGISTERED_VALUES);
    const error = await rejection(warm.client.createCheckout(SHOP, { cartId: CART }, BUYER));
    expect(error).toMatchObject({ code: "invalid_response", tool: "create_checkout" });
    expect(JSON.stringify(error)).not.toContain("full-secret-7714");
    expect(warm.requests.map((r) => r.tool)).toEqual(["create_checkout", "create_checkout"]);
  });
});
