// start_checkout over core's typed Checkout.outcome (T-04b after the T-04 review). An
// escalation must always reach the buyer as a handoff, whatever the model does.
import { describe, expect, it, vi } from "vitest";
import { createHandoffVault, UcpError } from "@tote/core";
import type {
  AuthTier,
  CartLine,
  Checkout,
  CheckoutOutcome,
  ContinueUrl,
  ShopDomain,
} from "@tote/core";
import { fakeContinueUrl, fakeUcpClient, fakeUntrustedText } from "@tote/core/testing";
import { createToteTools, runAgent } from "../src/index.js";
import type { ModelStepOutput } from "../src/index.js";
import {
  at,
  calls,
  cartFrom,
  checkoutFrom,
  final,
  lastEnvelopes,
  modelText,
  money,
  product,
  runOptions,
  scriptedModel,
  SHOP,
  toolContext,
  variant,
} from "./helpers.js";

const ESCALATION_URL = "https://example.invalid/continue/esc-77c1";
const READY_URL = "https://example.invalid/continue/ready-55d2";
const fits = variant({ id: "1", shop: SHOP, size: "10", price: money("89.99", "USD") });
const shoes = product({ id: "shoe", variants: [fits] });

function escalation(url: ContinueUrl): CheckoutOutcome {
  return { kind: "escalation", continueUrl: url };
}

/**
 * Tools whose createCheckout returns the given checkout. The cart has no continue_url.
 * Token tier by default: checkout is refused at the Anonymous tier.
 */
function setup(
  checkout: (shop: ShopDomain) => Promise<Checkout>,
  tier: AuthTier = "token",
  products = [shoes],
) {
  // The checkout carries the cart's own lines, as a well-behaved store returns them.
  let carted: readonly CartLine[] = [];
  const createCheckout = vi.fn(async (shop: ShopDomain, from: { readonly cartId: unknown }) => {
    void from;
    const made = await checkout(shop);
    return made.lines === undefined ? { ...made, lines: carted } : made;
  });
  const ucp = fakeUcpClient(
    {
      searchCatalog: () => Promise.resolve({ products }),
      createCart: (shop, input) => {
        carted = input.lines;
        return Promise.resolve(cartFrom(shop, input));
      },
      createCheckout,
    },
    tier,
  );
  const vault = createHandoffVault();
  const tools = createToteTools({ ucp, vault });
  return { tools, vault, createCheckout };
}

/** Searches, builds a cart and starts checkout through the tools directly. */
async function checkoutWith(
  checkout: (shop: ShopDomain) => Promise<Checkout>,
  tier: AuthTier = "token",
) {
  const env = { ...setup(checkout, tier), ...toolContext() };
  await env.tools.search.execute({ query: "shoes" }, env.context);
  const built = await env.tools.build_cart.execute(
    { shop: SHOP, lines: [{ variantId: fits.id, quantity: 1 }] },
    env.context,
  );
  if (!built.ok) throw new Error(built.error.code);
  const result = await env.tools.start_checkout.execute(
    { cartRef: built.data.cartRef },
    env.context,
  );
  return { ...env, result, cartRef: built.data.cartRef };
}

describe("start_checkout outcomes", () => {
  it("escalation: always a handoff to the escalation's continue_url", async () => {
    const url = fakeContinueUrl(ESCALATION_URL);
    // Checkout.continueUrl is absent on purpose: the handoff must come from the outcome.
    const env = await checkoutWith((shop) => Promise.resolve(checkoutFrom(shop, escalation(url))));
    if (!env.result.ok) throw new Error(env.result.error.code);
    const data = env.result.data;
    expect(data.outcome).toBe("escalation");
    if (data.outcome !== "escalation") return;
    expect(env.vault.resolve(data.handoff)?.reveal()).toBe(ESCALATION_URL);
    expect(env.events).toEqual([{ type: "handoff", handoff: data.handoff, shop: SHOP }]);
    expect(JSON.stringify(env.result)).not.toContain("esc-77c1");
    expect(JSON.stringify(env.result)).not.toContain("co1-");
  });

  it("asks core for a checkout of the session's cart, in the cart's shop", async () => {
    const url = fakeContinueUrl(ESCALATION_URL);
    const env = await checkoutWith((shop) => Promise.resolve(checkoutFrom(shop, escalation(url))));
    expect(env.createCheckout).toHaveBeenCalledTimes(1);
    const [shop, from] = env.createCheckout.mock.calls[0] ?? [];
    expect(shop).toBe(SHOP);
    expect(from).toEqual({ cartId: env.session.carts.get(env.cartRef)?.id });
  });

  it("ready and incomplete: a handoff when the checkout has a continue_url", async () => {
    for (const kind of ["ready", "incomplete"] as const) {
      const url = fakeContinueUrl(READY_URL);
      const env = await checkoutWith((shop) =>
        Promise.resolve(
          checkoutFrom(
            shop,
            { kind },
            {
              continueUrl: url,
              total: money("89.99", "USD"),
              messages: [{ code: "missing_shipping", content: fakeUntrustedText("Add address") }],
            },
          ),
        ),
      );
      if (!env.result.ok) throw new Error(env.result.error.code);
      const data = env.result.data;
      expect(data).toMatchObject({ outcome: kind, shop: SHOP, total: money("89.99", "USD") });
      expect(data.merchantMessages).toHaveLength(1);
      const handoff = "handoff" in data ? data.handoff : undefined;
      expect(handoff).toBeDefined();
      if (handoff === undefined) return;
      expect(env.vault.resolve(handoff)?.reveal()).toBe(READY_URL);
    }
  });

  it("ready without a continue_url, canceled and other: no handoff and no raw status", async () => {
    const outcomes: CheckoutOutcome[] = [
      { kind: "ready" },
      { kind: "canceled" },
      { kind: "other", status: "weird_status_q9" },
    ];
    for (const outcome of outcomes) {
      const env = await checkoutWith((shop) => Promise.resolve(checkoutFrom(shop, outcome)));
      if (!env.result.ok) throw new Error(env.result.error.code);
      expect(env.result.data).toEqual({ outcome: outcome.kind, shop: SHOP });
      expect(env.events).toEqual([]);
      expect(JSON.stringify(env.result)).not.toContain("weird_status_q9");
    }
  });

  it("a createCheckout failure is a ToolError, not a throw", async () => {
    const env = await checkoutWith(() =>
      Promise.reject(new UcpError("rate_limited", { message: "slow down", hint: "wait" })),
    );
    expect(env.result).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect(env.events).toEqual([]);
  });
});

describe("one checkout per cart per session (re-review item 1)", () => {
  it("a repeated start_checkout returns the stored output and handoff, no second checkout", async () => {
    const url = fakeContinueUrl(ESCALATION_URL);
    const env = await checkoutWith((shop) => Promise.resolve(checkoutFrom(shop, escalation(url))));
    const again = await env.tools.start_checkout.execute({ cartRef: env.cartRef }, env.context);
    expect(env.createCheckout).toHaveBeenCalledTimes(1);
    expect(again).toEqual(env.result);
    expect(env.events.filter((event) => event.type === "handoff")).toHaveLength(1);
  });

  it("two concurrent calls for one cart share one createCheckout", async () => {
    const url = fakeContinueUrl(ESCALATION_URL);
    const env = {
      ...setup((shop) => Promise.resolve(checkoutFrom(shop, escalation(url)))),
      ...toolContext(),
    };
    await env.tools.search.execute({ query: "shoes" }, env.context);
    const built = await env.tools.build_cart.execute(
      { shop: SHOP, lines: [{ variantId: fits.id, quantity: 1 }] },
      env.context,
    );
    if (!built.ok) throw new Error(built.error.code);
    const input = { cartRef: built.data.cartRef };
    const [a, b] = await Promise.all([
      env.tools.start_checkout.execute(input, env.context),
      env.tools.start_checkout.execute(input, env.context),
    ]);
    expect(env.createCheckout).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it("a failed checkout is not kept, so a retryable error can be retried", async () => {
    const url = fakeContinueUrl(ESCALATION_URL);
    let calls = 0;
    const env = await checkoutWith((shop) => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new UcpError("rate_limited", { message: "slow down", hint: "wait" }))
        : Promise.resolve(checkoutFrom(shop, escalation(url)));
    });
    expect(env.result).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    const retried = await env.tools.start_checkout.execute({ cartRef: env.cartRef }, env.context);
    expect(retried).toMatchObject({ ok: true, data: { outcome: "escalation" } });
    expect(env.createCheckout).toHaveBeenCalledTimes(2);
  });
});

describe("Anonymous tier (re-review item 3)", () => {
  it("start_checkout says checkout needs credentials, before any checkout call", async () => {
    const url = fakeContinueUrl(ESCALATION_URL);
    const env = await checkoutWith(
      (shop) => Promise.resolve(checkoutFrom(shop, escalation(url))),
      "anonymous",
    );
    expect(env.result).toMatchObject({
      ok: false,
      error: { code: "checkout_requires_credentials", retryable: false },
    });
    if (env.result.ok) return;
    expect(env.result.error.message).toMatch(/credentials/);
    expect(env.result.error.message).toMatch(/SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET/);
    expect(env.result.error.message).toMatch(/cart handoff/);
    expect(env.createCheckout).not.toHaveBeenCalled();
  });

  it("an unknown cart is still unknown_cart at the Anonymous tier", async () => {
    const env = {
      ...setup(() => Promise.reject(new Error("unused")), "anonymous"),
      ...toolContext(),
    };
    const result = await env.tools.start_checkout.execute(
      { cartRef: `cart_${"Z".repeat(22)}` },
      env.context,
    );
    expect(result).toMatchObject({ ok: false, error: { code: "unknown_cart" } });
  });
});

describe("escalation in a run", () => {
  it("reaches the buyer as a handoff even when the model's answer ignores it", async () => {
    const url = fakeContinueUrl(ESCALATION_URL);
    const { tools, vault, createCheckout } = setup((shop) =>
      Promise.resolve(checkoutFrom(shop, escalation(url))),
    );
    // Step 3 sends start_checkout with the cartRef from the build_cart envelope.
    const checkoutStep = (input: Parameters<typeof lastEnvelopes>[0]): ModelStepOutput => ({
      type: "tool_calls",
      calls: [
        {
          id: "call-1",
          name: "start_checkout",
          input: { cartRef: at(lastEnvelopes(input)[0], "untrusted_data", "cartRef") },
        },
      ],
      usage: { inputTokens: 100, outputTokens: 20 },
    });
    const { model, inputs } = scriptedModel([
      calls(["search", { query: "shoes" }]),
      calls(["build_cart", { shop: SHOP, lines: [{ variantId: fits.id, quantity: 1 }] }]),
      checkoutStep,
      final("All set."),
    ]);
    const options = runOptions(model, tools);
    const result = await runAgent(options);

    expect(createCheckout).toHaveBeenCalledTimes(1);
    const [envelope] = lastEnvelopes(inputs[3] ?? { system: "", messages: [], tools: [] });
    expect(at(envelope, "untrusted_data", "outcome")).toBe("escalation");
    const handoff = at(envelope, "untrusted_data", "handoff");
    expect(typeof handoff).toBe("string");

    // The run result carries the escalation handoff for the surface, regardless of the answer.
    expect(result.outcome).toBe("handoff_ready");
    expect(result.handoffs).toHaveLength(1);
    const [ref] = result.handoffs;
    expect(ref).toBe(handoff);
    if (ref === undefined) return;
    expect(vault.resolve(ref)?.reveal()).toBe(ESCALATION_URL);
    expect(options.events).toContainEqual({ type: "handoff", handoff: ref, shop: SHOP });

    // The URL and the checkout id never reached the model or the result.
    expect(modelText(inputs)).not.toContain("esc-77c1");
    expect(modelText(inputs)).not.toContain("co1-");
    expect(JSON.stringify(result)).not.toContain("esc-77c1");
  });
});
