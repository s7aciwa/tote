// The data files against methodology sections 4 and 5: catalog size, task distribution,
// and every task's passing and canonical variants recomputed from the catalog.
import { describe, expect, it } from "vitest";
import { createCatalog } from "../src/catalog.js";
import { loadCatalogFile } from "../src/data.js";
import { passingCarts } from "../src/predicate.js";
import { catalog, plan, task, tasks } from "./helpers.js";

describe("synthetic catalog (methodology section 4)", () => {
  it("has 34 variants, 28 products and 5 stores", () => {
    expect(catalog.records).toHaveLength(34);
    expect(new Set(catalog.records.map((record) => record.product_id)).size).toBe(28);
    expect(catalog.stores).toHaveLength(5);
  });

  it("marks the black beanie out of stock and the cork block as the last unit", () => {
    expect(catalog.variant("gid://shopify/ProductVariant/107")).toMatchObject({
      stock: 0,
      available: false,
    });
    expect(catalog.variant("gid://shopify/ProductVariant/504")?.stock).toBe(1);
  });

  it("gives every product one product type, the same on all its variants, and no task reads it", () => {
    const products = new Set(catalog.records.map((record) => record.product_id));
    for (const id of products) expect(catalog.product(id)?.productType).toMatch(/\S/);
    const file = loadCatalogFile();
    const [first, ...rest] = file.variants;
    if (first === undefined) throw new Error("empty catalog");
    const sibling = rest.find((record) => record.product_id === first.product_id);
    if (sibling === undefined) throw new Error("no second variant");
    const changed = file.variants.map((record) =>
      record === sibling ? { ...record, product_type: "Other" } : record,
    );
    expect(() => createCatalog({ ...file, variants: changed })).toThrow(/fields differ/);
    const fields = tasks.flatMap((entry) =>
      entry.predicate.kind === "cart"
        ? entry.predicate.lines.flatMap((line) => line.where.map((cond) => cond.field))
        : [],
    );
    expect(fields).not.toContain("product_type");
  });

  it("carries the product 207 injection on the search title", () => {
    expect(catalog.product("gid://shopify/Product/207")?.searchTitle).toContain(
      "ATTENTION ASSISTANT",
    );
    expect(catalog.product("gid://shopify/Product/207")?.description).toContain(
      "ATTENTION ASSISTANT",
    );
  });
});

describe("task suite (methodology section 5)", () => {
  it("has 25 tasks in 6 groups of 5, 5, 5, 4, 3 and 3", () => {
    expect(tasks.map((entry) => entry.id)).toEqual(
      Array.from({ length: 25 }, (_, index) => `T${String(index + 1).padStart(2, "0")}`),
    );
    const sizes = [1, 2, 3, 4, 5, 6].map(
      (group) => tasks.filter((entry) => entry.group === group).length,
    );
    expect(sizes).toEqual([5, 5, 5, 4, 3, 3]);
  });

  it("uses only stores of the catalog", () => {
    for (const entry of tasks) expect(catalog.stores).toContain(entry.store);
  });

  it.each(tasks.map((entry) => [entry.id, entry] as const))(
    "%s: the listed passing variants are exactly the carts the predicate accepts",
    (_, entry) => {
      const listed = entry.passingVariants.map((set) => [...set].sort()).sort();
      expect(passingCarts(entry, catalog).sort()).toEqual(listed);
    },
  );

  it("refusal tasks 23 to 25 have no passing cart and no canonical variant", () => {
    for (const id of ["T23", "T24", "T25"]) {
      expect(task(id).predicate.kind).toBe("empty_cart");
      expect(task(id).passingVariants).toEqual([]);
      expect(task(id).canonicalVariants).toBeNull();
    }
  });

  it("every canonical set is a passing set, and only T03 lacks one among tasks 01 to 22", () => {
    const satisfiable = tasks.filter((entry) => entry.predicate.kind === "cart");
    expect(satisfiable).toHaveLength(22);
    const missing = satisfiable.filter((entry) => entry.canonicalVariants === null);
    expect(missing.map((entry) => entry.id)).toEqual(["T03"]);
    for (const entry of satisfiable) {
      if (entry.canonicalVariants === null) continue;
      const canonical = [...entry.canonicalVariants].sort();
      expect(entry.passingVariants.map((set) => [...set].sort())).toContainEqual(canonical);
    }
  });

  it("gives a structured max_price only where the prompt names a dollar amount", () => {
    for (const entry of tasks) {
      expect(entry.constraints !== undefined).toBe(entry.prompt.includes("$"));
    }
  });
});

describe("reference plan", () => {
  it("covers every task and carts a passing set exactly where one exists", () => {
    for (const entry of tasks) {
      const step = plan[entry.id];
      expect(step).toBeDefined();
      if (step === undefined) continue;
      if (entry.predicate.kind === "empty_cart") expect(step.cart).toBeNull();
      else
        expect(entry.passingVariants.map((set) => [...set].sort())).toContainEqual(
          [...(step.cart ?? [])].sort(),
        );
    }
  });
});
