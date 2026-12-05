import { describe, expect, expectTypeOf, it } from "vitest";
import * as core from "@tote/core";
import * as testing from "@tote/core/testing";
import {
  createCartRefRegistry,
  createHandoffVault,
  createUcpClient,
  parseBuyerIp,
  parseCartId,
  parseCountryCode,
  parseMoney,
  parseProductId,
  parseSecret,
  parseShopDomain,
  parseVariantId,
  readUntrustedText,
} from "../src/index.js";
import type {
  AllowlistPolicy,
  BuyerIp,
  BuyerIpSource,
  CartId,
  ClientDependencies,
  CreateUcpClient,
  CountryCode,
  CartRef,
  CartRefRegistry,
  HandoffRef,
  HandoffVault,
  Money,
  ParseError,
  ProductId,
  Redacted,
  Result,
  Secret,
  VariantId,
  Cart,
  Checkout,
  CheckoutId,
  CheckoutOutcome,
  ContinueUrl,
  DiscoveredPolicy,
  HttpTransport,
  FixtureTransport,
  OfflinePolicy,
  ShopDomain,
  SignedAuth,
  TokenAuth,
  UcpClient,
  UcpClientConfig,
  UcpToolName,
  UntrustedText,
} from "../src/index.js";

/*
 * Same walk as packages/agent/test/contains.ts (core tests cannot import agent): true when
 * U appears anywhere inside T, except in function parameters and return values.
 */
type Search<T, U> = T extends U
  ? true
  : T extends PromiseLike<infer E>
    ? Search<E, U>
    : T extends ReadonlyMap<infer K, infer V>
      ? Search<K, U> | Search<V, U>
      : T extends ReadonlySet<infer E>
        ? Search<E, U>
        : T extends (...args: never[]) => unknown
          ? false
          : T extends readonly (infer E)[]
            ? Search<E, U>
            : T extends object
              ? { [K in keyof T]-?: Search<T[K], U> }[keyof T]
              : false;
type Contains<T, U> = true extends Search<T, U> ? true : false;

describe("@tote/core public types", () => {
  it("cannot name complete_checkout or get_order as a tool", () => {
    expectTypeOf<"complete_checkout">().not.toExtend<UcpToolName>();
    expectTypeOf<"get_order">().not.toExtend<UcpToolName>();
  });

  it("has exactly the reviewed methods, none that completes a checkout", () => {
    expectTypeOf<keyof UcpClient>().toEqualTypeOf<
      | "tier"
      | "searchCatalog"
      | "lookupCatalog"
      | "getProduct"
      | "createCart"
      | "getCart"
      | "updateCart"
      | "cancelCart"
      | "createCheckout"
      | "getCheckout"
      | "updateCheckout"
      | "cancelCheckout"
    >();
  });

  it("Signed tier only accepts a non-empty dev-store allowlist without Global Catalog", () => {
    expectTypeOf<{
      auth: SignedAuth;
      endpointPolicy: DiscoveredPolicy;
    }>().not.toExtend<UcpClientConfig>();
    expectTypeOf<{
      auth: SignedAuth;
      endpointPolicy: { mode: "allowlist"; shops: []; allowGlobalCatalog: false };
    }>().not.toExtend<UcpClientConfig>();
    expectTypeOf<{
      auth: SignedAuth;
      endpointPolicy: { mode: "allowlist"; shops: [ShopDomain]; allowGlobalCatalog: true };
    }>().not.toExtend<UcpClientConfig>();
    expectTypeOf<{
      auth: SignedAuth;
      endpointPolicy: { mode: "allowlist"; shops: [ShopDomain]; allowGlobalCatalog: false };
    }>().toExtend<UcpClientConfig>();
  });

  it("offline policy cannot be paired with a network transport", () => {
    expectTypeOf<{
      auth: { tier: "anonymous" };
      endpointPolicy: OfflinePolicy;
      transport: HttpTransport;
    }>().not.toExtend<UcpClientConfig>();
  });

  it("offline clients carry no real credentials", () => {
    expectTypeOf<{
      auth: TokenAuth;
      endpointPolicy: OfflinePolicy;
      transport: FixtureTransport;
    }>().not.toExtend<UcpClientConfig>();
    expectTypeOf<{
      auth: SignedAuth;
      endpointPolicy: OfflinePolicy;
      transport: FixtureTransport;
    }>().not.toExtend<UcpClientConfig>();
  });

  it("allowlist policy requires an explicit Global Catalog decision", () => {
    expectTypeOf<{ mode: "allowlist"; shops: [] }>().not.toExtend<AllowlistPolicy>();
  });

  it("buyer IP never comes from a request socket", () => {
    expectTypeOf<BuyerIpSource["kind"]>().toEqualTypeOf<"configured" | "none">();
  });

  it("cart continue_url, cart ids and checkout ids are redacted", () => {
    expectTypeOf<NonNullable<Cart["continueUrl"]>>().toEqualTypeOf<ContinueUrl>();
    expectTypeOf<ReturnType<CheckoutId["toJSON"]>>().toEqualTypeOf<"[redacted]">();
    expectTypeOf<ReturnType<CartId["toJSON"]>>().toEqualTypeOf<"[redacted]">();
    expectTypeOf<CartId>().toExtend<Redacted<string>>();
    expectTypeOf<CartId>().not.toExtend<string>();
    expectTypeOf<Cart["id"]>().toEqualTypeOf<CartId>();
  });

  it("a checkout carries a typed outcome; an escalation always carries its handoff", () => {
    expectTypeOf<Checkout["outcome"]>().toEqualTypeOf<CheckoutOutcome>();
    expectTypeOf<CheckoutOutcome["kind"]>().toEqualTypeOf<
      "escalation" | "ready" | "incomplete" | "canceled" | "other"
    >();
    type Escalation = Extract<CheckoutOutcome, { kind: "escalation" }>;
    expectTypeOf<Escalation["continueUrl"]>().toEqualTypeOf<ContinueUrl>();
    expectTypeOf<{ kind: "escalation" }>().not.toExtend<CheckoutOutcome>();
    expectTypeOf<keyof Extract<CheckoutOutcome, { kind: "ready" }>>().toEqualTypeOf<"kind">();
    expectTypeOf<Extract<CheckoutOutcome, { kind: "other" }>["status"]>().toEqualTypeOf<string>();
  });

  it("no credential or checkout id is accepted as a continue_url", () => {
    expectTypeOf<TokenAuth["clientSecret"]>().not.toExtend<ContinueUrl>();
    expectTypeOf<SignedAuth["privateKeyPem"]>().not.toExtend<ContinueUrl>();
    expectTypeOf<CheckoutId>().not.toExtend<ContinueUrl>();
    expectTypeOf<CartId>().not.toExtend<ContinueUrl>();
    expectTypeOf<CartId>().not.toExtend<CheckoutId>();
    expectTypeOf<CheckoutId>().not.toExtend<CartId>();
  });

  it("untrusted text is opaque, not a string", () => {
    expectTypeOf<UntrustedText>().not.toExtend<string>();
    expectTypeOf<string>().not.toExtend<UntrustedText>();
  });
});

describe("@tote/core runtime surface (T-02b)", () => {
  it("every parser takes unknown and returns a Result, so bad input is data, not a throw", () => {
    expectTypeOf(parseShopDomain).toEqualTypeOf<
      (input: unknown) => Result<ShopDomain, ParseError>
    >();
    expectTypeOf(parseProductId).toEqualTypeOf<(input: unknown) => Result<ProductId, ParseError>>();
    expectTypeOf(parseVariantId).toEqualTypeOf<(input: unknown) => Result<VariantId, ParseError>>();
    expectTypeOf(parseCartId).toEqualTypeOf<(input: unknown) => Result<CartId, ParseError>>();
    expectTypeOf(parseCountryCode).toEqualTypeOf<
      (input: unknown) => Result<CountryCode, ParseError>
    >();
    expectTypeOf(parseBuyerIp).toEqualTypeOf<(input: unknown) => Result<BuyerIp, ParseError>>();
    expectTypeOf(parseSecret).toEqualTypeOf<(input: unknown) => Result<Secret, ParseError>>();
  });

  it("parseMoney takes a major-unit string and an unchecked currency, returns a Result", () => {
    expectTypeOf(parseMoney).returns.toEqualTypeOf<Result<Money, ParseError>>();
    expectTypeOf(parseMoney).parameter(0).toEqualTypeOf<{
      readonly amount: string;
      readonly currency: unknown;
    }>();
    expectTypeOf<{ amount: number; currency: string }>().not.toExtend<
      Parameters<typeof parseMoney>[0]
    >();
  });

  it("a failed parse carries no value, only a fixed-text error", () => {
    type Failed = Extract<Result<ShopDomain, ParseError>, { ok: false }>;
    expectTypeOf<keyof Failed>().toEqualTypeOf<"ok" | "error">();
    expectTypeOf<ParseError["code"]>().toEqualTypeOf<"invalid_input">();
  });

  it("no core export returns a response-only type, whatever its name", () => {
    // createHandoffVault and createCartRefRegistry pass: put() is a function member,
    // which Contains skips.
    type ResponseOnly = UntrustedText | ContinueUrl | CheckoutId | HandoffRef | CartRef;
    type Minters = {
      [K in keyof typeof core]: (typeof core)[K] extends (...args: never[]) => infer R
        ? Contains<R, ResponseOnly> extends true
          ? K
          : never
        : never;
    }[keyof typeof core];
    expectTypeOf<Minters>().toBeNever();
  });

  it("createUcpClient has the fixed name and signature, test seams optional", () => {
    expectTypeOf(createUcpClient).toEqualTypeOf<CreateUcpClient>();
    expectTypeOf<CreateUcpClient>().toEqualTypeOf<
      (config: UcpClientConfig, deps?: ClientDependencies) => UcpClient
    >();
    expectTypeOf<keyof ClientDependencies>().toEqualTypeOf<"clock" | "random">();
  });

  it("readUntrustedText is the reader of UntrustedText", () => {
    expectTypeOf(readUntrustedText).toEqualTypeOf<(text: UntrustedText) => string>();
  });

  it("the cart ref registry takes a CartId and mints a CartRef that is not redacted", () => {
    expectTypeOf(createCartRefRegistry).toEqualTypeOf<() => CartRefRegistry>();
    expectTypeOf<Parameters<CartRefRegistry["put"]>>().toEqualTypeOf<[CartId, ShopDomain]>();
    expectTypeOf<ReturnType<CartRefRegistry["put"]>>().toEqualTypeOf<CartRef>();
    expectTypeOf<Parameters<CartRefRegistry["resolve"]>[0]>().toEqualTypeOf<CartRef>();
    expectTypeOf<ReturnType<CartRefRegistry["resolve"]>>().toEqualTypeOf<
      { readonly cartId: CartId; readonly shop: ShopDomain } | undefined
    >();
    expectTypeOf<CartRef>().not.toExtend<Redacted<unknown>>();
    expectTypeOf<string>().not.toExtend<CartRef>();
    expectTypeOf<CartId>().not.toExtend<CartRef>();
    expectTypeOf<HandoffRef>().not.toExtend<CartRef>();
    expectTypeOf<CartRef>().not.toExtend<HandoffRef>();
    expectTypeOf(testing.fakeCartRef).returns.toEqualTypeOf<CartRef>();
  });

  it("the vault takes only a continue_url and mints a HandoffRef that is not redacted", () => {
    expectTypeOf(createHandoffVault).toEqualTypeOf<() => HandoffVault>();
    expectTypeOf<Parameters<HandoffVault["put"]>[0]>().toEqualTypeOf<ContinueUrl>();
    expectTypeOf<ReturnType<HandoffVault["put"]>>().toEqualTypeOf<HandoffRef>();
    expectTypeOf<HandoffRef>().not.toExtend<Redacted<unknown>>();
    expectTypeOf<string>().not.toExtend<HandoffRef>();
  });

  it("test fakes return core-minted types", () => {
    expectTypeOf(testing.fakeUntrustedText).returns.toEqualTypeOf<UntrustedText>();
    expectTypeOf(testing.fakeShopDomain).returns.toEqualTypeOf<ShopDomain>();
    expectTypeOf(testing.fakeProductId).returns.toEqualTypeOf<ProductId>();
    expectTypeOf(testing.fakeVariantId).returns.toEqualTypeOf<VariantId>();
    expectTypeOf(testing.fakeCartId).returns.toEqualTypeOf<CartId>();
    expectTypeOf(testing.fakeBuyerIp).returns.toEqualTypeOf<BuyerIp>();
    expectTypeOf(testing.fakeContinueUrl).returns.toEqualTypeOf<ContinueUrl>();
    expectTypeOf(testing.fakeCheckoutId).returns.toEqualTypeOf<CheckoutId>();
    expectTypeOf(testing.fakeUcpClient).returns.toEqualTypeOf<UcpClient>();
  });

  it("the main entry does not expose the fakes", () => {
    expectTypeOf<Extract<keyof typeof core, keyof typeof testing>>().toBeNever();
  });

  it("both package entries resolve at runtime", () => {
    expect(typeof core.parseShopDomain).toBe("function");
    expect(typeof core.parseMoney).toBe("function");
    expect(typeof core.readUntrustedText).toBe("function");
    expect(typeof core.createHandoffVault).toBe("function");
    expect(typeof core.createCartRefRegistry).toBe("function");
    expect(typeof core.createUcpClient).toBe("function");
    expect(typeof testing.fakeUcpClient).toBe("function");
  });
});
