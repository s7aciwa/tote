import { describe, expect, expectTypeOf, it } from "vitest";
import type {
  BuyerIp,
  Cart,
  CartId,
  CartRef as CoreCartRef,
  CheckoutId,
  ContinueUrl,
  HandoffRef as CoreHandoffRef,
  HandoffVault as CoreHandoffVault,
  Redacted,
  Secret,
  ShopDomain,
  VariantId,
} from "@tote/core";
import { createHandoffVault, parseShopDomain, readUntrustedText } from "@tote/core";
import { fakeCartId, fakeUcpClient, fakeUntrustedText } from "@tote/core/testing";
import type {
  AgentEvent,
  AgentRunOptions,
  AgentRunResult,
  BuildCartOutput,
  CartRef,
  CartSummary,
  CompareOutput,
  HandoffRef,
  HandoffVault,
  ModelStepInput,
  SearchOutput,
  CandidateView,
  ConstraintExtraction,
  SessionState,
  StartCheckoutOutput,
  ToolError,
  ToolErrorCode,
  ToolResult,
  ToteToolName,
} from "../src/index.js";
import type { Contains } from "./contains.js";

type AnyRedacted = Redacted<unknown>;

describe("Contains helper", () => {
  it("finds a redacted value at any depth and in unions", () => {
    expectTypeOf<
      Contains<{ a: { b: readonly ContinueUrl[] } }, AnyRedacted>
    >().toEqualTypeOf<true>();
    expectTypeOf<Contains<{ a: string } | { b: ContinueUrl }, AnyRedacted>>().toEqualTypeOf<true>();
    expectTypeOf<Contains<{ a: string; b: HandoffRef }, AnyRedacted>>().toEqualTypeOf<false>();
  });

  it("finds a redacted value inside Map, Set and Promise", () => {
    expectTypeOf<
      Contains<{ a: ReadonlyMap<string, ContinueUrl> }, AnyRedacted>
    >().toEqualTypeOf<true>();
    expectTypeOf<
      Contains<{ a: ReadonlyMap<ContinueUrl, string> }, AnyRedacted>
    >().toEqualTypeOf<true>();
    expectTypeOf<Contains<{ a: ReadonlySet<ContinueUrl> }, AnyRedacted>>().toEqualTypeOf<true>();
    expectTypeOf<Contains<{ a: Promise<ContinueUrl> }, AnyRedacted>>().toEqualTypeOf<true>();
    expectTypeOf<
      Contains<{ a: ReadonlyMap<string, HandoffRef> }, AnyRedacted>
    >().toEqualTypeOf<false>();
    expectTypeOf<
      Contains<{ a: ReadonlySet<string>; b: Promise<number> }, AnyRedacted>
    >().toEqualTypeOf<false>();
  });

  it("finds the continue_url inside SessionState.carts (control: not model-facing)", () => {
    expectTypeOf<Contains<SessionState, AnyRedacted>>().toEqualTypeOf<true>();
  });
});

describe("@tote/agent public types", () => {
  it("nothing the model or an observer sees holds a redacted value", () => {
    expectTypeOf<Contains<AgentEvent, AnyRedacted>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ModelStepInput, AnyRedacted>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolError, AnyRedacted>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolResult<SearchOutput>, AnyRedacted>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolResult<CandidateView>, AnyRedacted>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolResult<CompareOutput>, AnyRedacted>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolResult<BuildCartOutput>, AnyRedacted>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolResult<StartCheckoutOutput>, AnyRedacted>>().toEqualTypeOf<false>();
  });

  it("constraint extraction holds no redacted value (T-05)", () => {
    expectTypeOf<Contains<ConstraintExtraction, AnyRedacted>>().toEqualTypeOf<false>();
  });

  it("start_checkout reports Tote's outcome kind, and an escalation always has a handoff", () => {
    expectTypeOf<StartCheckoutOutput["outcome"]>().toEqualTypeOf<
      "escalation" | "ready" | "incomplete" | "canceled" | "other"
    >();
    expectTypeOf<
      Extract<StartCheckoutOutput, { outcome: "escalation" }>["handoff"]
    >().toEqualTypeOf<HandoffRef>();
    expectTypeOf<StartCheckoutOutput>().not.toHaveProperty("status");
    expectTypeOf<"not_available">().not.toExtend<ToolErrorCode>();
  });

  it("run results hold no redacted value, so the Index never holds a continue_url", () => {
    expectTypeOf<Contains<AgentRunResult, AnyRedacted>>().toEqualTypeOf<false>();
  });

  it("a HandoffRef is not a redacted value", () => {
    expectTypeOf<HandoffRef>().not.toExtend<AnyRedacted>();
  });

  it("the vault stores only continue_url values", () => {
    expectTypeOf<Parameters<HandoffVault["put"]>[0]>().toEqualTypeOf<ContinueUrl>();
  });

  it("exposes exactly the five Tote tools", () => {
    expectTypeOf<ToteToolName>().toEqualTypeOf<
      "search" | "get_product" | "compare" | "build_cart" | "start_checkout"
    >();
  });

  it("tracks shops, and binds each seen variant to its shop", () => {
    expectTypeOf<SessionState["seenShops"]>().toEqualTypeOf<ReadonlySet<ShopDomain>>();
    expectTypeOf<SessionState["seenVariants"]>().toEqualTypeOf<
      ReadonlyMap<VariantId, ShopDomain>
    >();
  });

  it("every run states who may approve a constraint override", () => {
    expectTypeOf<AgentRunOptions["overridePolicy"]["mode"]>().toEqualTypeOf<"deny" | "ask_buyer">();
  });

  it("every run seeds its shops from configuration", () => {
    expectTypeOf<AgentRunOptions>().toHaveProperty("shopScope");
  });

  it("runs accept only adapters that send the provider's no-training option", () => {
    expectTypeOf<AgentRunOptions["model"]["trainingOptOut"]>().toEqualTypeOf<"sent">();
  });
});

describe("CartRef instead of CartId (T-04b)", () => {
  it("no model-facing or run-result type holds a CartId", () => {
    expectTypeOf<Contains<AgentEvent, CartId>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ModelStepInput, CartId>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolError, CartId>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolResult<SearchOutput>, CartId>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolResult<CandidateView>, CartId>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolResult<CompareOutput>, CartId>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolResult<BuildCartOutput>, CartId>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ToolResult<StartCheckoutOutput>, CartId>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<ConstraintExtraction, CartId>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<CartSummary, CartId>>().toEqualTypeOf<false>();
    expectTypeOf<Contains<AgentRunResult, CartId>>().toEqualTypeOf<false>();
  });

  it("control: the session's Cart values still hold the CartId (not model-facing)", () => {
    expectTypeOf<Contains<SessionState, CartId>>().toEqualTypeOf<true>();
    expectTypeOf<Contains<Cart, CartId>>().toEqualTypeOf<true>();
  });

  it("the model and the run result address carts by CartRef only", () => {
    expectTypeOf<CartRef>().toEqualTypeOf<CoreCartRef>();
    expectTypeOf<CartRef>().not.toExtend<AnyRedacted>();
    expectTypeOf<BuildCartOutput["cartRef"]>().toEqualTypeOf<CartRef>();
    expectTypeOf<CartSummary["cartRef"]>().toEqualTypeOf<CartRef>();
    expectTypeOf<SessionState["carts"]>().toEqualTypeOf<ReadonlyMap<CartRef, Cart>>();
    expectTypeOf<"unknown_cart">().toExtend<ToolErrorCode>();
  });
});

describe("core runtime surface as agent sees it (T-02b)", () => {
  it("HandoffRef and HandoffVault are core's types, re-exported", () => {
    expectTypeOf<HandoffRef>().toEqualTypeOf<CoreHandoffRef>();
    expectTypeOf<HandoffVault>().toEqualTypeOf<CoreHandoffVault>();
  });

  it("agent test code can import the core parsers, reader, vault and fakes", () => {
    for (const f of [
      createHandoffVault,
      parseShopDomain,
      readUntrustedText,
      fakeCartId,
      fakeUcpClient,
      fakeUntrustedText,
    ]) {
      expect(typeof f).toBe("function");
    }
  });
});

describe("brands cannot be forged outside core without an assertion (T-02b review item 1)", () => {
  // Each line below compiled when brands were keyed by a public "__brand" property. The
  // brand key is now a core-private unique symbol, so each must stay a type error.
  type PublicBrand<B extends string> = { readonly __brand: B };
  const redactedShape: Redacted<string> = {
    redacted: true,
    reveal: () => "https://attacker.example/pay",
    toString: () => "[redacted]",
    toJSON: () => "[redacted]",
  };

  it("Object.assign cannot brand a string", () => {
    const shopBrand: PublicBrand<"ShopDomain"> = { __brand: "ShopDomain" };
    // @ts-expect-error -- ShopDomain comes only from parseShopDomain
    const shop: ShopDomain = Object.assign("evil.example", shopBrand);
    // @ts-expect-error -- BuyerIp comes only from parseBuyerIp
    const ip: BuyerIp = Object.assign("127.0.0.1", { __brand: "BuyerIp" } as const);
    // @ts-expect-error -- HandoffRef comes only from a HandoffVault
    const ref: HandoffRef = Object.assign("ref-1", { __brand: "HandoffRef" } as const);
    expect([shop, ip, ref]).toHaveLength(3);
  });

  it("an object literal or spread cannot build a redacted brand", () => {
    const forgedUrl: Redacted<string> & PublicBrand<"ContinueUrl"> = {
      ...redactedShape,
      __brand: "ContinueUrl",
    };
    const forgedSecret: Redacted<string> & PublicBrand<"Secret"> = {
      ...redactedShape,
      __brand: "Secret",
    };
    const forgedCheckout: Redacted<string> & PublicBrand<"CheckoutId"> = {
      ...redactedShape,
      __brand: "CheckoutId",
    };
    // @ts-expect-error -- ContinueUrl comes only from core's response parser
    const url: ContinueUrl = forgedUrl;
    // @ts-expect-error -- Secret comes only from parseSecret
    const secret: Secret = forgedSecret;
    // @ts-expect-error -- CheckoutId comes only from core's response parser
    const checkout: CheckoutId = forgedCheckout;
    expect([url, secret, checkout]).toHaveLength(3);
  });
});
