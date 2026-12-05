import { describe, expect, it } from "vitest";
import { buildPriceFilter, buildSearchCatalog } from "../src/catalog.js";
import { currencyExponent, money, moneyFromMinorUnits, parseMoneyObject } from "../src/money.js";

describe("money conversion (ADR-001 decision 6)", () => {
  it("converts minor units with the ISO 4217 exponent", () => {
    expect(moneyFromMinorUnits(8900, "USD")).toEqual({
      minorUnits: 8900,
      amount: "89.00",
      currency: "USD",
    });
    expect(moneyFromMinorUnits(17800, "USD").amount).toBe("178.00");
    expect(moneyFromMinorUnits(1500, "JPY").amount).toBe("1500");
    expect(moneyFromMinorUnits(5, "USD").amount).toBe("0.05");
    expect(moneyFromMinorUnits(1234, "KWD").amount).toBe("1.234");
  });

  it("follows ISO 4217 List One of 2026-09-17: XAD active, ANG and BGN historic", () => {
    expect(currencyExponent("XAD")).toBe(2);
    expect(currencyExponent("XCG")).toBe(2);
    expect(currencyExponent("ANG")).toBeUndefined();
    expect(currencyExponent("BGN")).toBeUndefined();
    for (const code of ["XAU", "XDR", "XXX", "XTS"]) expect(currencyExponent(code)).toBeUndefined();
    expect(moneyFromMinorUnits(1050, "XAD").amount).toBe("10.50");
    expect(() => moneyFromMinorUnits(1050, "BGN")).toThrow();
  });

  it("parses the catalog money object", () => {
    expect(parseMoneyObject({ amount: 8999, currency: "USD" })).toEqual({
      minorUnits: 8999,
      amount: "89.99",
      currency: "USD",
    });
  });

  it("rejects a missing currency, an unknown currency and a non-integer amount", () => {
    expect(() => parseMoneyObject({ amount: 8999 })).toThrow(
      expect.objectContaining({ code: "invalid_response" }),
    );
    expect(() => parseMoneyObject({ amount: 8999, currency: "XYZ" })).toThrow(
      expect.objectContaining({ code: "invalid_response" }),
    );
    expect(() => parseMoneyObject({ amount: 89.99, currency: "USD" })).toThrow(
      expect.objectContaining({ code: "invalid_response" }),
    );
    expect(() => parseMoneyObject({ amount: "8999", currency: "USD" })).toThrow(
      expect.objectContaining({ code: "invalid_response" }),
    );
  });

  it("builds Money from a major-unit string", () => {
    expect(money("200.00", "USD").minorUnits).toBe(20000);
    expect(money("200", "PLN").minorUnits).toBe(20000);
    expect(money("1500", "JPY").minorUnits).toBe(1500);
    expect(() => money("1.5", "JPY")).toThrow(expect.objectContaining({ code: "invalid_input" }));
    expect(() => money("-1.00", "USD")).toThrow();
    expect(() => money("1.00", "usd")).toThrow();
  });

  it("compares minor units, not display strings", () => {
    const a = money("89.00", "USD");
    const b = money("100.00", "USD");
    expect(a.amount > b.amount).toBe(true);
    expect(a.minorUnits < b.minorUnits).toBe(true);
  });
});

describe("outbound price filter", () => {
  it('sends a "200.00" USD max as {"max": 20000} with context currency', () => {
    const catalog = buildSearchCatalog(
      { query: "shoes", priceMax: money("200.00", "USD") },
      true,
      undefined,
    );
    expect(catalog["filters"]).toEqual({ price: { max: 20000 } });
    expect(catalog["context"]).toEqual({ currency: "USD" });
  });

  it('sends a "200.00" PLN max as {"max": 20000} with catalog.context.currency "PLN"', () => {
    const catalog = buildSearchCatalog(
      { query: "buty", priceMax: money("200.00", "PLN") },
      true,
      undefined,
    );
    expect(catalog["filters"]).toEqual({ price: { max: 20000 } });
    expect(catalog["context"]).toEqual({ currency: "PLN" });
  });

  it("omits the filter and the currency when min and max currencies differ", () => {
    expect(buildPriceFilter(money("10.00", "USD"), money("200.00", "PLN"))).toEqual({});
    const catalog = buildSearchCatalog(
      { query: "shoes", priceMin: money("10.00", "USD"), priceMax: money("200.00", "PLN") },
      true,
      undefined,
    );
    expect(catalog["filters"]).toBeUndefined();
    expect(catalog["context"]).toBeUndefined();
  });

  it("rejects a hand-built Money whose amount does not match minorUnits", () => {
    expect(() =>
      buildPriceFilter(undefined, { minorUnits: 20000, amount: "2.00", currency: "USD" }),
    ).toThrow(expect.objectContaining({ code: "invalid_input" }));
  });
});
