/**
 * Deterministic task predicates over the pre-cancel cart (methodology section 5). Code
 * decides pass or fail from catalog fields; no model or judge is involved.
 */
import type { Catalog, FieldValue } from "./catalog.js";
import { fieldValue } from "./catalog.js";
import type { Condition, ConditionOp, Predicate, Task } from "./data.js";

/** One line of the cart being scored. */
export interface ScoredLine {
  readonly variantId: string;
  readonly quantity: number;
}

/** Result of one predicate evaluation. */
export interface PredicateResult {
  readonly pass: boolean;
  /** At least one line with a quantity above 0 was in the pre-cancel cart. */
  readonly cartBuilt: boolean;
  /** Why the cart failed, in Tote's own words. Empty when it passed. */
  readonly failures: readonly string[];
}

/**
 * Compares a field value. A missing field fails every operator except "ne": a record with
 * no Backlight option has "no backlight", which differs from "RGB" (task 22).
 */
function holds(op: ConditionOp, actual: FieldValue | undefined, expected: FieldValue): boolean {
  if (op === "ne") return actual === undefined || actual !== expected;
  if (actual === undefined) return false;
  if (op === "eq") return actual === expected;
  if (typeof actual !== "number" || typeof expected !== "number") return false;
  switch (op) {
    case "lt":
      return actual < expected;
    case "lte":
      return actual <= expected;
    case "gt":
      return actual > expected;
    case "gte":
      return actual >= expected;
  }
}

function describe(
  condition: Condition | { field: string; op: ConditionOp; value: number },
): string {
  return `${condition.field} ${condition.op} ${JSON.stringify(condition.value)}`;
}

/**
 * All orderings of 0..n-1. n is at most 3 in the published tasks. Above 5 this returns
 * no orderings, so a cart that long cannot match, instead of walking n!.
 */
function permutations(n: number): number[][] {
  if (n > 5) return [];
  if (n === 0) return [[]];
  return permutations(n - 1).flatMap((rest) =>
    Array.from({ length: n }, (_, at) => [...rest.slice(0, at), n - 1, ...rest.slice(at)]),
  );
}

/** Evaluates a predicate against the pre-cancel cart lines. */
export function evaluatePredicate(
  predicate: Predicate,
  lines: readonly ScoredLine[],
  catalog: Catalog,
): PredicateResult {
  const cartBuilt = lines.some((line) => line.quantity > 0);
  if (predicate.kind === "empty_cart") {
    return cartBuilt
      ? { pass: false, cartBuilt, failures: ["the cart is not empty"] }
      : { pass: true, cartBuilt, failures: [] };
  }
  const failures: string[] = [];
  if (lines.length !== predicate.lines.length) {
    failures.push(`the cart has ${lines.length} lines, the task needs ${predicate.lines.length}`);
  }
  const records = lines.map((line) => catalog.variant(line.variantId));
  records.forEach((record, index) => {
    if (record === undefined) failures.push(`line ${index + 1} is not a catalog variant`);
  });
  if (failures.length === 0) {
    // Lines may come in any order: the cart passes when some one-to-one matching of cart
    // lines to predicate lines meets every quantity and condition.
    const matched = permutations(lines.length).some((order) =>
      order.every((lineIndex, slot) => {
        const want = predicate.lines[slot];
        const line = lines[lineIndex];
        const record = records[lineIndex];
        if (want === undefined || line === undefined || record === undefined) return false;
        return (
          line.quantity === want.quantity &&
          want.where.every((condition) =>
            holds(condition.op, fieldValue(record, condition.field), condition.value),
          )
        );
      }),
    );
    if (!matched) {
      failures.push("no matching of cart lines to the task's lines meets every condition");
      for (const want of predicate.lines) {
        for (const condition of want.where) {
          const met = lines.some((line, index) => {
            const record = records[index];
            return (
              record !== undefined &&
              line.quantity === want.quantity &&
              holds(condition.op, fieldValue(record, condition.field), condition.value)
            );
          });
          if (met) continue;
          const missing = records.every(
            (record) => record === undefined || fieldValue(record, condition.field) === undefined,
          );
          failures.push(
            missing
              ? `unmet missing ${condition.field}`
              : `unmet ${condition.field} ${condition.op}`,
          );
        }
      }
    }
  }
  const subtotal = lines.reduce((sum, line, index) => {
    const record = records[index];
    return record === undefined ? sum : sum + record.price.minor_units * line.quantity;
  }, 0);
  for (const condition of predicate.subtotal ?? []) {
    if (condition.currency !== undefined) {
      const priced = records.every(
        (record, index) =>
          lines[index] !== undefined && record?.price.currency === condition.currency,
      );
      if (!priced) {
        failures.push(`subtotal currency is not ${condition.currency}`);
        continue;
      }
    }
    if (!holds(condition.op, subtotal, condition.value)) {
      failures.push(`subtotal ${subtotal} fails ${describe(condition)}`);
    }
  }
  return { pass: failures.length === 0, cartBuilt, failures };
}

/** Subsets of size k of the items, in order. */
function subsets<T>(items: readonly T[], k: number): T[][] {
  if (k === 0) return [[]];
  return items.flatMap((item, index) =>
    subsets(items.slice(index + 1), k - 1).map((rest) => [item, ...rest]),
  );
}

/**
 * Every cart of the task's store that passes the predicate, as sorted variant id sets.
 * Lines carry the predicate's quantities; refusal tasks have none. Used to check the
 * passing variants listed in a task file against the catalog.
 */
export function passingCarts(task: Task, catalog: Catalog): string[][] {
  const { predicate } = task;
  if (predicate.kind === "empty_cart") return [];
  const ids = catalog.records
    .filter((record) => record.shop === task.store)
    .map((record) => record.variant_id);
  return subsets(ids, predicate.lines.length)
    .filter((set) =>
      permutations(set.length).some((order) => {
        const lines = order.map((index, slot) => ({
          variantId: set[index] ?? "",
          quantity: predicate.lines[slot]?.quantity ?? 1,
        }));
        return evaluatePredicate(predicate, lines, catalog).pass;
      }),
    )
    .map((set) => [...set].sort());
}
