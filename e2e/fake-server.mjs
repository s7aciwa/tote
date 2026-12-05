// One HTTP server on 127.0.0.1 that plays every outside party for the e2e suite: the
// Shopify token endpoint, the Global Catalog and shop UCP MCP endpoints, and the OpenRouter
// chat completions API with a scripted model. The child processes reach it only through
// e2e/preload.mjs, which routes their HTTPS and fetch calls here by Host header.
// Every secret it hands out contains SENTINEL, so tests can scan all output for it.
import { Buffer } from "node:buffer";
import { createServer } from "node:http";

/** Marker inside every continue_url, checkout key, token and cart id. */
export const SENTINEL = "E2E-SENTINEL-7731";
export const CONTINUE_PREFIX = `https://example.invalid/checkout/${SENTINEL}`;

/** A Global Catalog variant on the wire. amount in minor units. */
export function variant(options) {
  return {
    id: `gid://shopify/ProductVariant/${options.id}`,
    title: options.title,
    price: { amount: options.amount, currency: options.currency ?? "EUR" },
    availability: { available: true },
    options: [{ name: options.optionName ?? "Shoe size", label: options.size }],
    checkout_url: `https://${options.shop}/cart/${options.id}:1`,
    seller: {
      id: "gid://shopify/Shop/900001",
      name: "E2E Shop",
      domain: options.shop,
      url: `https://${options.shop}`,
    },
  };
}

function rpc(id, structuredContent) {
  return { jsonrpc: "2.0", id, result: { structuredContent } };
}

function rpcError(id) {
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "not served by the fake" } };
}

function totals(amount) {
  return [
    { type: "subtotal", amount, display_text: "Subtotal" },
    { type: "total", amount, display_text: "Total" },
  ];
}

/** The tool results the fake model has seen, parsed, newest last. */
function toolResults(messages) {
  return messages
    .filter((message) => message.role === "tool")
    .map((message) => {
      try {
        return JSON.parse(String(message.content));
      } catch {
        return {};
      }
    });
}

/** The variant ids the model already tried to cart. */
function triedVariants(messages) {
  const tried = new Set();
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) {
      if (call.function?.name !== "build_cart") continue;
      const args = JSON.parse(call.function.arguments);
      for (const line of args.lines ?? []) tried.add(line.variantId);
    }
  }
  return tried;
}

const CARTABLE = new Set(["satisfies", "satisfies_pending_shipping"]);

/**
 * The scripted model: search, compare everything, cart the first cartable offer not yet
 * tried, start its checkout at the Token tier, then answer. After an out_of_stock or
 * undeliverable result it carts the next offer. Stateless: it reads the message history.
 */
function nextStep(messages, scenario) {
  const results = toolResults(messages);
  const last = results.at(-1);
  if (last === undefined) return { tool: "search", args: { query: scenario.query } };
  if (last.tool === "search" && last.ok) {
    const ids = last.untrusted_data.candidates.flatMap((c) => c.variants.map((v) => v.variantId));
    return { tool: "compare", args: { variantIds: ids } };
  }
  const compared = [...results].reverse().find((r) => r.tool === "compare" && r.ok);
  const tried = triedVariants(messages);
  const nextOffer = () =>
    compared?.untrusted_data.results.find(
      (r) => CARTABLE.has(r.verdict) && r.outOfStock !== true && !tried.has(r.variantId),
    );
  const cartNext = () => {
    const offer = nextOffer();
    return offer === undefined
      ? { answer: "No offer met every constraint." }
      : { tool: "build_cart", args: { shop: offer.shop, lines: [{ variantId: offer.variantId }] } };
  };
  if (last.tool === "compare") return cartNext();
  if (last.tool === "build_cart") {
    if (last.ok) {
      return scenario.checkout
        ? { tool: "start_checkout", args: { cartRef: last.untrusted_data.cartRef } }
        : { answer: `Cart ready. Handoff: ${last.untrusted_data.handoff ?? "none"}` };
    }
    return cartNext();
  }
  if (last.tool === "start_checkout") {
    if (last.ok) return { answer: `Checkout ready. Handoff: ${last.untrusted_data.handoff}` };
    return cartNext();
  }
  return { answer: "Done." };
}

function completion(step, index) {
  const usage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, cost: 0.0001 };
  if (step.answer !== undefined) {
    return {
      id: `gen-${String(index)}`,
      object: "chat.completion",
      created: 1763600000,
      model: "e2e/scripted",
      choices: [
        { index: 0, finish_reason: "stop", message: { role: "assistant", content: step.answer } },
      ],
      usage,
    };
  }
  return {
    id: `gen-${String(index)}`,
    object: "chat.completion",
    created: 1763600000,
    model: "e2e/scripted",
    choices: [
      {
        index: 0,
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_${String(index)}`,
              type: "function",
              function: { name: step.tool, arguments: JSON.stringify(step.args) },
            },
          ],
        },
      },
    ],
    usage,
  };
}

/**
 * Starts the fake on 127.0.0.1. scenario: { query, products, checkout, outOfStock: Set of
 * variant ids, undeliverable: Set of variant ids }. Returns { port, calls, close, setScenario }.
 */
export async function startFake(initial) {
  let scenario = initial;
  const calls = [];
  const carts = new Map();
  let modelSteps = 0;

  const handle = (host, path, body) => {
    if (host === "openrouter.ai" && path === "/openrouter/api/v1/chat/completions") {
      modelSteps += 1;
      calls.push({ host, tool: "model", body });
      return completion(nextStep(body.messages ?? [], scenario), modelSteps);
    }
    if (host === "api.shopify.com" && path === "/auth/access_token") {
      calls.push({ host, tool: "token" });
      return { access_token: `token-${SENTINEL}`, expires_in: 3600 };
    }
    if (path !== "/api/ucp/mcp" || body.method !== "tools/call") return undefined;
    const tool = body.params?.name;
    const args = body.params?.arguments ?? {};
    calls.push({ host, tool, args });
    if (host === "catalog.shopify.com" && tool === "search_catalog") {
      return rpc(body.id, { products: scenario.products });
    }
    if (tool === "create_cart") {
      const lines = args.cart?.line_items ?? [];
      const cartNumber = carts.size + 1;
      const id = `gid://shopify/Cart/c${String(cartNumber)}-${SENTINEL}`;
      const wanted = lines.map((line) => line.item.id);
      const out = wanted.some((v) => scenario.outOfStock?.has(v));
      const kept = out ? [] : lines;
      carts.set(id, kept);
      return rpc(body.id, {
        id,
        currency: "EUR",
        line_items: kept.map((line, index) => ({
          id: `gid://shopify/CartLine/l${String(index)}?cart=c${String(cartNumber)}`,
          item: { id: line.item.id, title: "E2E item", price: 11500 },
          quantity: line.quantity,
        })),
        totals: totals(11500),
        messages: out
          ? [{ type: "error", code: "merchandise_out_of_stock", content: "Out of stock." }]
          : [],
        ...(out ? {} : { continue_url: `${CONTINUE_PREFIX}/cart-${String(cartNumber)}` }),
      });
    }
    if (tool === "create_checkout") {
      const cartId = JSON.stringify(args).match(/gid:\/\/shopify\/Cart\/[^"]+/)?.[0];
      const lines = (cartId && carts.get(cartId)) ?? [];
      const undeliverable = lines.some((line) => scenario.undeliverable?.has(line.item.id));
      return rpc(body.id, {
        id: `gid://shopify/Checkout/co-${String(calls.length)}?key=${SENTINEL}-key`,
        status: "requires_escalation",
        currency: "EUR",
        line_items: lines.map((line, index) => ({
          id: `gid://shopify/CheckoutLine/k${String(index)}`,
          item: { id: line.item.id, title: "E2E item", price: 11500 },
          quantity: line.quantity,
          totals: totals(11500),
        })),
        totals: totals(11500),
        links: [],
        payment: { instruments: [] },
        messages: undeliverable
          ? [{ type: "error", code: "address_undeliverable", content: "Cannot deliver." }]
          : [{ type: "error", code: "delivery_address_required", content: "Address needed." }],
        continue_url: `${CONTINUE_PREFIX}/checkout-${String(calls.length)}`,
      });
    }
    return rpcError(body.id);
  };

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        body = {};
      }
      const host = String(req.headers["x-e2e-host"] ?? "");
      const answer = handle(host, req.url ?? "", body);
      res.writeHead(answer === undefined ? 404 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(answer ?? { error: "not found" }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    port: typeof address === "object" && address !== null ? address.port : 0,
    calls,
    setScenario(next) {
      scenario = next;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
