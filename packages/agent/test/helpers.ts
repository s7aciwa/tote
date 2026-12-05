// Test helpers: a scripted fake ModelAdapter, product builders over core fakes, and an
// offline core client over a FixtureTransport. Values come only from core parsers and
// @tote/core/testing (ADR-001 decision 2).
import { createFixtureTransport, createUcpClient, parseMoney } from "@tote/core";
import type {
  Cart,
  CartInput,
  CatalogTarget,
  Checkout,
  CheckoutOutcome,
  Money,
  Product,
  ShopDomain,
  UcpClient,
  UcpRequest,
  Variant,
} from "@tote/core";
import {
  fakeCartId,
  fakeCheckoutId,
  fakeProductId,
  fakeShopDomain,
  fakeUntrustedText,
  fakeVariantId,
} from "@tote/core/testing";
import {
  createSession,
  DEFAULT_RUN_LIMITS,
  type AgentEvent,
  type AgentRunOptions,
  type Constraint,
  type ModelStepInput,
  type ModelStepOutput,
  type OptedOutModelAdapter,
  type OverridePolicy,
  type SessionState,
  type ToolContext,
  type ToteToolset,
} from "../src/index.js";

export const SHOP: ShopDomain = fakeShopDomain("good-shoes.myshopify.com");
export const OTHER_SHOP: ShopDomain = fakeShopDomain("other-shoes.myshopify.com");
export const GLOBAL: CatalogTarget = { kind: "global" };

/** Money through core's parser. Throws on input the parser refuses. */
export function money(amount: string, currency: string): Money {
  const parsed = parseMoney({ amount, currency });
  if (!parsed.ok) throw new Error(`bad test money ${amount} ${currency}`);
  return parsed.value;
}

/** A variant built from core fakes. */
export function variant(options: {
  readonly id: string;
  readonly title?: string;
  readonly shop?: ShopDomain | undefined;
  readonly price?: Money;
  readonly size?: string;
  readonly available?: boolean | "unknown";
}): Variant {
  return {
    id: fakeVariantId(`gid://shopify/ProductVariant/${options.id}`),
    ...(options.shop !== undefined ? { shop: options.shop } : {}),
    title: fakeUntrustedText(options.title ?? `Variant ${options.id}`),
    options:
      options.size === undefined
        ? []
        : [{ name: fakeUntrustedText("Size"), value: fakeUntrustedText(options.size) }],
    price: options.price ?? money("89.99", "USD"),
    available: options.available ?? true,
  };
}

/** A product built from core fakes. */
export function product(options: {
  readonly id: string;
  readonly title?: string;
  readonly description?: string;
  readonly vendor?: string;
  readonly variants: readonly Variant[];
}): Product {
  return {
    id: fakeProductId(`gid://shopify/p/${options.id}`),
    title: fakeUntrustedText(options.title ?? `Product ${options.id}`),
    ...(options.description !== undefined
      ? { description: fakeUntrustedText(options.description) }
      : {}),
    ...(options.vendor !== undefined ? { vendor: fakeUntrustedText(options.vendor) } : {}),
    variants: options.variants,
  };
}

/** Shape of a CartRef minted by core: "cart_" and 16 random bytes in base64url. */
export const CART_REF = /^cart_[A-Za-z0-9_-]{22}$/;

/** A cart as core would return it, built from the input. */
export function cartFrom(
  shop: ShopDomain,
  input: CartInput,
  extra: Partial<Pick<Cart, "continueUrl" | "messages" | "total">> = {},
): Cart {
  return {
    id: fakeCartId("gid://shopify/Cart/c1-test"),
    shop,
    lines: input.lines,
    messages: extra.messages ?? [],
    ...(extra.total !== undefined ? { total: extra.total } : {}),
    ...(extra.continueUrl !== undefined ? { continueUrl: extra.continueUrl } : {}),
  };
}

/** The raw UCP status core derives each outcome kind from. */
function rawStatus(outcome: CheckoutOutcome): string {
  switch (outcome.kind) {
    case "escalation":
      return "requires_escalation";
    case "ready":
      return "ready_for_complete";
    case "incomplete":
      return "incomplete";
    case "canceled":
      return "canceled";
    case "other":
      return outcome.status;
  }
}

/**
 * A checkout as core would return it, with the given typed outcome. Without lines it is a
 * checkout core parsed no lines from, which start_checkout refuses.
 */
export function checkoutFrom(
  shop: ShopDomain,
  outcome: CheckoutOutcome,
  extra: Partial<Pick<Checkout, "continueUrl" | "messages" | "total" | "lines">> = {},
): Checkout {
  return {
    id: fakeCheckoutId("gid://shopify/Checkout/co1-test?key=co1-key-secret"),
    shop,
    status: rawStatus(outcome),
    outcome,
    messages: extra.messages ?? [],
    ...(extra.lines !== undefined ? { lines: extra.lines } : {}),
    ...(extra.total !== undefined ? { total: extra.total } : {}),
    ...(extra.continueUrl !== undefined ? { continueUrl: extra.continueUrl } : {}),
  };
}

/** One step of a scripted model: sees the step input, returns the step output. */
export type ScriptStep = (input: ModelStepInput) => ModelStepOutput;

const USAGE = { inputTokens: 100, outputTokens: 20 } as const;

/** A tool_calls step. Ids are call-1, call-2, ... within the step. */
export function calls(...list: readonly (readonly [string, unknown])[]): ScriptStep {
  return () => ({
    type: "tool_calls",
    calls: list.map(([name, input], index) => ({ id: `call-${index + 1}`, name, input })),
    usage: USAGE,
  });
}

/** A final step. */
export function final(text: string): ScriptStep {
  return () => ({ type: "final", text, usage: USAGE });
}

/** A scripted fake ModelAdapter that records every step input. */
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

/** The parsed envelopes of the tool messages answering the model's last tool calls. */
export function lastEnvelopes(input: ModelStepInput): unknown[] {
  const out: unknown[] = [];
  for (let index = input.messages.length - 1; index >= 0; index -= 1) {
    const message = input.messages[index];
    if (message === undefined || message.role !== "tool") break;
    const parsed: unknown = JSON.parse(message.content);
    out.unshift(parsed);
  }
  return out;
}

/** Every string the model saw: system prompt, all messages, tool definitions. */
export function modelText(inputs: readonly ModelStepInput[]): string {
  return JSON.stringify(inputs);
}

/** Options for runAgent with safe defaults: deny policy, Global Catalog, default limits. */
export function runOptions(
  model: OptedOutModelAdapter,
  tools: ToteToolset,
  overrides: Partial<AgentRunOptions> = {},
): AgentRunOptions & { readonly events: AgentEvent[] } {
  const events: AgentEvent[] = [];
  return {
    task: { prompt: "Find running shoes" },
    model,
    shopScope: { configuredShops: [], defaultSearchTarget: GLOBAL },
    tools,
    limits: DEFAULT_RUN_LIMITS,
    overridePolicy: { mode: "deny" },
    onEvent: (event) => events.push(event),
    ...overrides,
    events,
  };
}

/** A session and tool context for calling tools directly. */
export function toolContext(
  options: {
    readonly constraints?: readonly Constraint[];
    readonly configuredShops?: readonly ShopDomain[];
    readonly defaultSearchTarget?: CatalogTarget;
    readonly overridePolicy?: OverridePolicy;
    /** The buyer's quantity, as ConstraintExtraction.quantity. Default 1. */
    readonly quantity?: number;
    /** The buyer's number of items, as ConstraintExtraction.lines. Default 1. */
    readonly lines?: number;
  } = {},
): {
  readonly context: ToolContext;
  readonly session: SessionState;
  readonly events: AgentEvent[];
} {
  const events: AgentEvent[] = [];
  const session = createSession({
    shopScope: {
      configuredShops: options.configuredShops ?? [],
      defaultSearchTarget: options.defaultSearchTarget ?? GLOBAL,
    },
    constraints: options.constraints ?? [],
    ...(options.quantity !== undefined ? { quantity: options.quantity } : {}),
    ...(options.lines !== undefined ? { lines: options.lines } : {}),
    onEvent: (event) => events.push(event),
  });
  return {
    context: {
      session,
      signal: new AbortController().signal,
      overridePolicy: options.overridePolicy ?? { mode: "deny" },
    },
    session,
    events,
  };
}

/** A Global Catalog search_catalog JSON-RPC body holding the given wire products. */
export function catalogBody(products: readonly unknown[]): unknown {
  return { jsonrpc: "2.0", id: 1, result: { structuredContent: { products } } };
}

/**
 * A real core UcpClient: offline policy, Anonymous auth, FixtureTransport answering
 * search_catalog with body. Records the requests that reached the transport.
 */
export function offlineCatalogClient(body: unknown): {
  readonly client: UcpClient;
  readonly requests: UcpRequest[];
} {
  const requests: UcpRequest[] = [];
  const transport = createFixtureTransport((request) => {
    requests.push(request);
    return { status: 200, headers: {}, body };
  });
  const client = createUcpClient({
    auth: { tier: "anonymous" },
    endpointPolicy: { mode: "offline" },
    transport,
    agentProfileUrl: "https://example.invalid/agent-profile.json",
  });
  return { client, requests };
}

/** A wire-format Global Catalog variant sold by a Shopify shop. */
export function wireVariant(options: {
  readonly id: string;
  readonly title: string;
  readonly amount: number;
  readonly size: string;
  readonly domain: string;
  readonly checkoutUrl?: string;
  readonly sellerUrl?: string;
}): unknown {
  return {
    id: `gid://shopify/ProductVariant/${options.id}`,
    title: options.title,
    price: { amount: options.amount, currency: "USD" },
    availability: { available: true },
    options: [{ name: "Size", label: options.size }],
    checkout_url: options.checkoutUrl ?? `https://${options.domain}/cart/${options.id}:1`,
    seller: {
      id: "gid://shopify/Shop/987654321",
      name: "Seller",
      domain: options.domain,
      url: options.sellerUrl ?? `https://${options.domain}`,
    },
  };
}
