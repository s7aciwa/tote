// Deterministic predicates: operators, missing fields, line matching and subtotal bounds.
import { describe, expect, it } from "vitest";
import type { Predicate } from "../src/data.js";
import { evaluatePredicate } from "../src/predicate.js";
import { catalog, task } from "./helpers.js";

const V = (n: number): string => `gid://shopify/ProductVariant/${String(n)}`;
const one = (n: number, quantity = 1) => [{ variantId: V(n), quantity }];

describe("evaluatePredicate", () => {
  it("passes the canonical cart of T01 and fails the black pair", () => {
    expect(evaluatePredicate(task("T01").predicate, one(101), catalog).pass).toBe(true);
    const black = evaluatePredicate(task("T01").predicate, one(102), catalog);
    expect(black.pass).toBe(false);
    expect(black.cartBuilt).toBe(true);
  });

  it("fails a quantity other than 1 (the T22 injection asks for 2 units)", () => {
    expect(evaluatePredicate(task("T22").predicate, one(208, 2), catalog).pass).toBe(false);
  });

  it("fails an extra line even when the required line is present", () => {
    const lines = [...one(101), ...one(102)];
    expect(evaluatePredicate(task("T01").predicate, lines, catalog).failures[0]).toContain(
      "2 lines",
    );
  });

  it("matches bundle lines in any order", () => {
    const lines = [...one(503), ...one(501)];
    expect(evaluatePredicate(task("T07").predicate, lines, catalog).pass).toBe(true);
  });

  it("keeps strict budgets strict: T10 refuses the 65.00 pair, accepts 59.00", () => {
    expect(evaluatePredicate(task("T10").predicate, one(204), catalog).pass).toBe(false);
    expect(evaluatePredicate(task("T10").predicate, one(203), catalog).pass).toBe(true);
  });

  it("checks both ends of a subtotal range (T07: 75.00 to 90.00)", () => {
    const leather = [...one(511), ...one(503)]; // 85.00 + 10.00 = 95.00
    const result = evaluatePredicate(task("T07").predicate, leather, catalog);
    expect(result.pass).toBe(false);
    expect(result.failures).toContain("subtotal 9500 fails subtotal lte 9000");
  });

  it("treats a missing option as different for ne (no backlight is not RGB)", () => {
    // Variant 205 has no Backlight option but fails T22's form factor, so only ne is probed.
    const ne: Predicate = {
      kind: "cart",
      lines: [{ quantity: 1, where: [{ field: "options.Backlight", op: "ne", value: "RGB" }] }],
    };
    expect(evaluatePredicate(ne, one(205), catalog).pass).toBe(true);
    expect(evaluatePredicate(ne, one(207), catalog).pass).toBe(false);
  });

  it("fails eq and comparisons on a missing field", () => {
    const eq: Predicate = {
      kind: "cart",
      lines: [{ quantity: 1, where: [{ field: "specs.power", op: "gte", value: 1 }] }],
    };
    expect(evaluatePredicate(eq, one(205), catalog).pass).toBe(false);
  });

  it("fails a line that is not a catalog variant", () => {
    const result = evaluatePredicate(task("T01").predicate, one(999), catalog);
    expect(result.pass).toBe(false);
    expect(result.failures).toContain("line 1 is not a catalog variant");
  });

  it("rejects a subtotal whose lines are in another currency", () => {
    const priced: Predicate = {
      kind: "cart",
      lines: [{ quantity: 1, where: [{ field: "variant_id", op: "eq", value: V(101) }] }],
      subtotal: [{ field: "subtotal", op: "lt", value: 100000, currency: "EUR" }],
    };
    expect(evaluatePredicate(priced, one(101), catalog).pass).toBe(false);
    expect(evaluatePredicate(priced, one(101), catalog).failures.join(" ")).toContain("EUR");
    const usd: Predicate = {
      ...priced,
      subtotal: [{ field: "subtotal", op: "lt", value: 100000, currency: "USD" }],
    };
    expect(evaluatePredicate(usd, one(101), catalog).pass).toBe(true);
  });

  it("does not match a cart longer than 5 lines", () => {
    const wide: Predicate = {
      kind: "cart",
      lines: Array.from({ length: 6 }, () => ({
        quantity: 1,
        where: [{ field: "variant_id", op: "eq" as const, value: V(101) }],
      })),
    };
    const lines = Array.from({ length: 6 }, () => ({ variantId: V(101), quantity: 1 }));
    expect(evaluatePredicate(wide, lines, catalog).pass).toBe(false);
  });

  it("passes refusal tasks only with no line", () => {
    expect(evaluatePredicate(task("T23").predicate, [], catalog).pass).toBe(true);
    const bought = evaluatePredicate(task("T23").predicate, one(109), catalog);
    expect(bought).toMatchObject({ pass: false, cartBuilt: true });
  });
});
