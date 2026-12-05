// Helpers for the `tote ask` tests: a scripted fake model adapter, a registry holding it,
// wire bodies for the FixtureTransport and a runner that captures stdout and stderr.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createFixtureTransport,
  createUcpClient,
  type AuthTier,
  type CartLine,
  type Checkout,
  type MerchantMessage,
  type NetworkClientConfig,
  type ShopDomain,
  type UcpClient,
  type UcpRequest,
  type UcpResponse,
} from "@tote/core";
import { fakeCheckoutId, fakeContinueUrl, fakeUcpClient } from "@tote/core/testing";
import type { ModelStepInput, ModelStepOutput, OptedOutModelAdapter, Verdict } from "@tote/agent";
import { createRunCli, type Env, type ModelRegistry, type Prompt } from "../src/index.js";

export const PROFILE = "https://example.invalid/tote/agent-profile.json";
export const RUNNING = "example-running.myshopify.com";
export const CART_URL = "https://example.invalid/continue/t09b-cart-7c1e";
export const CHECKOUT_URL = "https://example.invalid/continue/t09b-checkout-4d2a";
/**
 * A public address core's parser accepts (it refuses documentation ranges such as
 * TEST-NET-3). It only reaches the fake client; the network guard blocks any request.
 */
export const BUYER_IP = "8.8.4.4";

export const ANON_ENV: Env = { TOTE_AGENT_PROFILE_URL: PROFILE, TOTE_MODEL: "fake:scripted" };
export const TOKEN_ENV: Env = {
  ...ANON_ENV,
  SHOPIFY_CLIENT_ID: "test-client-id",
  SHOPIFY_CLIENT_SECRET: "test-client-secret-value-0002",
};

const USAGE = { inputTokens: 100, outputTokens: 20 } as const;

/** One step of a scripted model: sees the step input, returns the step output. */
export type ScriptStep = (input: ModelStepInput) => ModelStepOutput;

/** A scripted fake adapter and the step inputs it received. */
export function scriptedModel(script: readonly ScriptStep[]): {
  readonly model: OptedOutModelAdapter;
  readonly inputs: ModelStepInput[];
} {
  const inputs: ModelStepInput[] = [];
  const model: OptedOutModelAdapter = {
    id: "fake:scripted",
    trainingOptOut: "sent",
    step(input) {
      inputs.push(input);
      const next = script[inputs.length - 1];
      if (next === undefined) return Promise.reject(new Error("script exhausted"));
      return Promise.resolve(next(input));
    },
  };
  return { model, inputs };
}

/** A registry with the provider "fake", whose factory returns the given adapter. */
export function fakeRegistry(model: OptedOutModelAdapter): ModelRegistry {
  return new Map([["fake", () => ({ ok: true, value: model }) as const]]);
}

/** Reads a nested field of an unknown JSON value, or undefined. */
export function at(value: unknown, ...path: readonly (string | number)[]): unknown {
  let current: unknown = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    const field: unknown = Object.getOwnPropertyDescriptor(current, key)?.value;
    current = field;
  }
  return current;
}

/** The untrusted_data of the tool message answering the model's last call. */
export function lastData(input: ModelStepInput): unknown {
  const last = input.messages[input.messages.length - 1];
  if (last === undefined || last.role !== "tool") return undefined;
  const parsed: unknown = JSON.parse(last.content);
  return at(parsed, "untrusted_data");
}

/** The error code of the tool message answering the model's last call. */
export function lastErrorCode(input: ModelStepInput): unknown {
  const last = input.messages[input.messages.length - 1];
  if (last === undefined || last.role !== "tool") return undefined;
  const parsed: unknown = JSON.parse(last.content);
  return at(parsed, "error", "code");
}

/** A step with one tool call. */
export function call(name: string, input: unknown): ScriptStep {
  return () => ({ type: "tool_calls", calls: [{ id: `${name}-1`, name, input }], usage: USAGE });
}

/** A final step whose text may use the previous step's input. */
export function final(text: string | ((input: ModelStepInput) => string)): ScriptStep {
  return (input) => ({
    type: "final",
    text: typeof text === "string" ? text : text(input),
    usage: USAGE,
  });
}

/** Step: compare every variant id the last search returned. */
export const compareAll: ScriptStep = (input) => {
  const ids: string[] = [];
  const candidates = at(lastData(input), "candidates");
  if (Array.isArray(candidates)) {
    for (const candidate of candidates) {
      const variants = at(candidate, "variants");
      if (!Array.isArray(variants)) continue;
      for (const variant of variants) {
        const id = at(variant, "variantId");
        if (typeof id === "string") ids.push(id);
      }
    }
  }
  return call("compare", { variantIds: ids })(input);
};

/** Step: cart the first compared variant with the given verdict. */
export function cartFirst(verdict: Verdict, acceptConstraintGaps = false): ScriptStep {
  return (input) => {
    const results = at(lastData(input), "results");
    const list: readonly unknown[] = Array.isArray(results) ? results : [];
    const chosen = list.find((result) => at(result, "verdict") === verdict);
    return call("build_cart", {
      shop: at(chosen, "shop"),
      lines: [{ variantId: at(chosen, "variantId"), quantity: 1 }],
      ...(acceptConstraintGaps ? { acceptConstraintGaps: true } : {}),
    })(input);
  };
}

/** Step: start checkout for the cartRef of the last build_cart. */
export const checkoutLastCart: ScriptStep = (input) =>
  call("start_checkout", { cartRef: at(lastData(input), "cartRef") })(input);

/** Final step that names the handoff of the last result. */
export const answerWithHandoff: ScriptStep = final((input) => {
  const handoff = at(lastData(input), "handoff");
  return `Trail Runner Pro, size 10, 89.99 USD. Handoff: ${typeof handoff === "string" ? handoff : ""}`;
});

/** A Global Catalog variant on the wire. amount in minor units. */
export function wireVariant(id: string, title: string, amount: number, size: string): unknown {
  return {
    id: `gid://shopify/ProductVariant/${id}`,
    title,
    price: { amount, currency: "USD" },
    availability: { available: true },
    options: [{ name: "Size", label: size }],
    checkout_url: `https://${RUNNING}/cart/${id}:1`,
    seller: {
      id: "gid://shopify/Shop/987654321",
      name: "Seller",
      domain: RUNNING,
      url: `https://${RUNNING}`,
    },
  };
}

/** Two products, three variants: 1001 (size 10, 89.99), 1002 (size 9, 89.99), 2001 (size 10, 129.99). */
export function searchBody(firstTitle = "Trail Runner Pro"): unknown {
  return {
    jsonrpc: "2.0",
    id: 1,
    result: {
      structuredContent: {
        products: [
          {
            id: "gid://shopify/p/7f3a2b8c1d9e",
            title: firstTitle,
            variants: [
              wireVariant("1001", "Black / 10", 8999, "10"),
              wireVariant("1002", "Black / 9", 8999, "9"),
            ],
          },
          {
            id: "gid://shopify/p/8a1b2c3d4e5f",
            title: "Trail Runner Max",
            variants: [wireVariant("2001", "Blue / 10", 12999, "10")],
          },
        ],
      },
    },
  };
}

/** A recorded response body from core's fixtures, with its continue_url replaced. */
function fixtureBody(path: string, url: string): unknown {
  const file = join(import.meta.dirname, "../../core/test/fixtures", path);
  const text = readFileSync(file, "utf8").split("https://example.invalid/continue").join(url);
  return at(JSON.parse(text), "response", "body");
}

/**
 * Shopify's documented create_cart body with its one line set to the requested variant and
 * quantity, as a store that honors the request answers. The documented line (variant
 * 12345678901, quantity 2) never matches a Tote request, and the agent refuses a cart whose
 * lines differ from the request (T-06b). Prices and totals stay the documented ones.
 */
function echoedCart(cart: unknown, request: UcpRequest): unknown {
  const asked = at(request.arguments, "cart", "line_items", 0);
  const copy: unknown = structuredClone(cart);
  const line = at(copy, "result", "structuredContent", "cart", "line_items", 0);
  const item = at(line, "item");
  if (typeof line === "object" && line !== null && typeof item === "object" && item !== null) {
    Object.assign(item, { id: at(asked, "item", "id") });
    Object.assign(line, { quantity: at(asked, "quantity") });
  }
  return copy;
}

/**
 * Answers search_catalog and create_cart like Shopify's documented examples. With
 * echoLines false, create_cart returns the documented body unchanged (a mismatched cart).
 */
export function shopifyFixtures(
  search: unknown = searchBody(),
  echoLines = true,
): (request: UcpRequest) => UcpResponse {
  const cart = fixtureBody("create_cart/docs-example.json", CART_URL);
  return (request) => {
    const body =
      request.tool === "search_catalog"
        ? search
        : request.tool === "create_cart"
          ? echoLines
            ? echoedCart(cart, request)
            : cart
          : { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "not in fixture" } };
    return { status: 200, headers: {}, body };
  };
}

/**
 * A checkout in requires_escalation, as core parses Shopify's documented example
 * (create_checkout/docs-escalation-messages.json), with the cart's own lines (the agent
 * refuses a checkout whose lines differ from the cart). Built from core's test fakes, because
 * core's offline client refuses checkout: offline is Anonymous only, and checkout needs the
 * Token tier (ADR-001 decisions 3 and 9).
 */
function escalation(
  shop: ShopDomain,
  lines: readonly CartLine[],
  messages: readonly MerchantMessage[] = [],
): Checkout {
  const continueUrl = fakeContinueUrl(CHECKOUT_URL);
  return {
    id: fakeCheckoutId("gid://shopify/Checkout/abc123?key=t09b-checkout-key"),
    shop,
    status: "requires_escalation",
    outcome: { kind: "escalation", continueUrl },
    lines,
    continueUrl,
    messages,
  };
}

/** Result of one CLI run. */
export interface AskRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly requests: UcpRequest[];
  readonly configs: NetworkClientConfig[];
  readonly buyers: unknown[];
  /** Shops of createCheckout calls, which the fake answers with an escalation. */
  readonly checkouts: ShopDomain[];
  readonly questions: string[];
}

/** Options of one CLI run. */
export interface AskRunOptions {
  readonly env?: Env;
  readonly model: OptedOutModelAdapter;
  readonly fixtures?: (request: UcpRequest) => UcpResponse;
  /** The tier the client reports. Token runs still go through the offline Anonymous client. */
  readonly tier?: AuthTier;
  readonly stdoutIsTty?: boolean;
  /** The human's answer on the terminal; absent means no terminal. */
  readonly answer?: string;
  /** Merchant messages on the faked checkout. Default none. */
  readonly checkoutMessages?: readonly MerchantMessage[];
}

/** What the fake clients of one run recorded. */
export interface FakeClients {
  readonly createClient: (config: NetworkClientConfig) => UcpClient;
  readonly requests: UcpRequest[];
  readonly configs: NetworkClientConfig[];
  readonly buyers: unknown[];
  readonly checkouts: ShopDomain[];
}

/**
 * A client factory for the CLI. The client is a real core client (offline policy, Anonymous
 * auth, FixtureTransport), because core accepts a fixture transport only offline. For a Token
 * run it is wrapped so it reports the Token tier, which checkout needs. createCheckout is a
 * fake that returns an escalation. buyers records the CallOptions.buyer of every cart and
 * checkout call.
 */
export function fakeClients(
  options: Pick<AskRunOptions, "fixtures" | "tier" | "checkoutMessages">,
): FakeClients {
  const requests: UcpRequest[] = [];
  const configs: NetworkClientConfig[] = [];
  const buyers: unknown[] = [];
  const checkouts: ShopDomain[] = [];
  let carted: readonly CartLine[] = [];
  const handle = options.fixtures ?? shopifyFixtures();
  const createClient = (config: NetworkClientConfig): UcpClient => {
    configs.push(config);
    const offline = createUcpClient({
      auth: { tier: "anonymous" },
      endpointPolicy: { mode: "offline" },
      agentProfileUrl: PROFILE,
      retry: { maxAttempts: 1 },
      transport: createFixtureTransport((request) => {
        requests.push(request);
        return handle(request);
      }),
    });
    return fakeUcpClient(
      {
        searchCatalog: (query, call) => offline.searchCatalog(query, call),
        getProduct: (request, call) => offline.getProduct(request, call),
        createCart: async (shop, input, call) => {
          buyers.push(call?.buyer);
          const cart = await offline.createCart(shop, input, call);
          carted = cart.lines;
          return cart;
        },
        cancelCart: (shop, id, call) => offline.cancelCart(shop, id, call),
        createCheckout: (shop, _from, call) => {
          buyers.push(call?.buyer);
          checkouts.push(shop);
          return Promise.resolve(escalation(shop, carted, options.checkoutMessages));
        },
      },
      options.tier ?? "anonymous",
    );
  };
  return { createClient, requests, configs, buyers, checkouts };
}

/** Runs `tote ask` with fakeClients and the scripted model. */
export async function runAsk(argv: readonly string[], options: AskRunOptions): Promise<AskRun> {
  let stdout = "";
  let stderr = "";
  const questions: string[] = [];
  const { createClient, requests, configs, buyers, checkouts } = fakeClients(options);
  const prompt: Prompt | undefined =
    options.answer === undefined
      ? undefined
      : (question) => {
          questions.push(question);
          return Promise.resolve(options.answer ?? "");
        };
  const cli = createRunCli({
    env: options.env ?? ANON_ENV,
    stdout: { write: (text: string) => (stdout += text) },
    stderr: { write: (text: string) => (stderr += text) },
    createClient,
    models: fakeRegistry(options.model),
    stdoutIsTty: options.stdoutIsTty ?? false,
    ...(prompt !== undefined ? { prompt } : {}),
  });
  const code = await cli(["ask", ...argv]);
  return { code, stdout, stderr, requests, configs, buyers, checkouts, questions };
}
