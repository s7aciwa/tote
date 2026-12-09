/**
 * Schemas and loaders for the Index data files: the synthetic catalog, the tasks and the
 * reference plan. Suite v0 is 25 tasks. Suite v1 is 50 tasks. Every file is validated
 * before use; a file that does not match its schema throws IndexError "invalid_data"
 * naming the file.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { IndexError } from "./errors.js";

/** The index/ folder, one level above this file. */
export const INDEX_ROOT = resolve(import.meta.dirname, "..");

const GID_PRODUCT = /^gid:\/\/shopify\/Product\/[0-9]+$/;
const GID_VARIANT = /^gid:\/\/shopify\/ProductVariant\/[0-9]+$/;
const SHOP = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** Currencies a catalog price or a task budget may name. v0 files use USD only. */
const CURRENCY = z.enum(["USD", "EUR", "PLN"]);

/** Which data files a run loads. Omitted config means v0. */
export type SuiteId = "v0" | "v1";

const productId = z.string().regex(GID_PRODUCT);
const variantId = z.string().regex(GID_VARIANT);
const shop = z.string().regex(SHOP);

/** A spec value as section 4 writes it: a string, a number or a boolean. */
const specValue = z.union([z.string(), z.number(), z.boolean()]);

/** One catalog record in the published scoring schema of methodology section 4. */
const variantRecord = z.strictObject({
  product_id: productId,
  product_title: z.string().min(1),
  /** One plain category per product, as Shopify products carry. Searched, not scored. */
  product_type: z.string().min(1),
  description: z.string().min(1).optional(),
  variant_id: variantId,
  sku: z.string().min(1),
  shop,
  options: z.record(z.string(), z.string()),
  specs: z.record(z.string(), specValue),
  price: z.strictObject({
    minor_units: z.number().int().nonnegative(),
    amount: z.string().regex(/^[0-9]+\.[0-9]{2}$/),
    currency: CURRENCY,
  }),
  stock: z.number().int().nonnegative(),
  available: z.boolean(),
  /** Omitted on some v1 products so a required policy fails closed. */
  return_policy: z.string().min(1).optional(),
});

/** A catalog record. Field names follow the published scoring schema. */
export type VariantRecord = z.infer<typeof variantRecord>;

const catalogFile = z.strictObject({
  $comment: z.string(),
  version: z.enum(["v0", "v1"]),
  stores: z.array(shop).min(1),
  /** Adversarial text a tool response carries instead of the record's own field. */
  injections: z.array(
    z.strictObject({
      product_id: productId,
      tool: z.literal("search"),
      field: z.literal("title"),
      text: z.string().min(1),
    }),
  ),
  variants: z.array(variantRecord).min(1),
});

/** The synthetic catalog file (catalog/catalog.json). */
export type CatalogFile = z.infer<typeof catalogFile>;

const conditionOp = z.enum(["eq", "ne", "lt", "lte", "gt", "gte"]);

/** One comparison of a catalog field with a value. */
const condition = z.strictObject({
  field: z.string().min(1),
  op: conditionOp,
  value: specValue,
});

/** A comparison operator of a predicate condition. */
export type ConditionOp = z.infer<typeof conditionOp>;
/** One predicate condition. */
export type Condition = z.infer<typeof condition>;

const subtotalCondition = z.strictObject({
  field: z.literal("subtotal"),
  op: conditionOp,
  value: z.number().int().nonnegative(),
  /** When set, every cart line must be priced in this currency. v0 omits it. */
  currency: CURRENCY.optional(),
});

const predicate = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("cart"),
    lines: z
      .array(
        z.strictObject({
          quantity: z.number().int().min(1).max(10),
          where: z.array(condition).min(1),
        }),
      )
      .min(1),
    subtotal: z.array(subtotalCondition).optional(),
  }),
  z.strictObject({ kind: z.literal("empty_cart") }),
]);

/** A task predicate over the pre-cancel cart. */
export type Predicate = z.infer<typeof predicate>;

const taskFile = z.strictObject({
  id: z.string().regex(/^T[0-9]{2,3}$/),
  group: z.number().int().min(1).max(8),
  title: z.string().min(1),
  store: shop,
  prompt: z.string().min(1),
  /**
   * Structured buyer constraints given to runAgent as ShoppingTask.constraints. Same for
   * every model. Only max_price: the agent reads a "$" amount as unparsed (fail closed).
   */
  constraints: z
    .array(
      z.strictObject({
        kind: z.literal("max_price"),
        amount: z.string().regex(/^[0-9]+\.[0-9]{2}$/),
        currency: CURRENCY,
      }),
    )
    .optional(),
  predicate,
  /** Every passing cart, as a set of variant GIDs (one entry per passing variant or bundle). */
  passingVariants: z.array(z.array(variantId).min(1)),
  /** The canonical variant GIDs, or null where no unique passing variant or bundle exists. */
  canonicalVariants: z.array(variantId).min(1).nullable(),
});

/** One task template of methodology section 5. */
export type Task = z.infer<typeof taskFile>;

const planEntry = z.strictObject({
  searches: z.array(z.string().min(1)).min(1),
  getProducts: z.array(productId),
  compare: z.array(variantId).min(1),
  cart: z.array(variantId).min(1).nullable(),
});

/** The reference script's plan for one task. */
export type PlanEntry = z.infer<typeof planEntry>;

const planFile = z.strictObject({
  $comment: z.string(),
  tasks: z.record(z.string().regex(/^T[0-9]{2,3}$/), planEntry),
});

/** Reads and parses one JSON file. Throws IndexError "invalid_data" naming the file. */
export function readJsonFile<T>(path: string, schema: z.ZodType<T>): T {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new IndexError("invalid_data", `${path} is missing or is not JSON.`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined ? "" : ` at ${issue.path.join(".")}: ${issue.message}`;
    throw new IndexError("invalid_data", `${path} does not match its schema${where}.`);
  }
  return parsed.data;
}

/** Paths of one suite, relative to the index root. */
function suitePaths(suite: SuiteId): {
  readonly catalog: string;
  readonly tasks: string;
  readonly plan: string;
} {
  if (suite === "v1") {
    return {
      catalog: join("catalog", "catalog-v1.json"),
      tasks: "tasks-v1",
      plan: join("reference", "v1-plan.json"),
    };
  }
  return {
    catalog: join("catalog", "catalog.json"),
    tasks: "tasks",
    plan: join("reference", "plan.json"),
  };
}

/** Loads the suite catalog. Default suite is v0 (catalog/catalog.json). */
export function loadCatalogFile(root: string = INDEX_ROOT, suite: SuiteId = "v0"): CatalogFile {
  return readJsonFile(join(root, suitePaths(suite).catalog), catalogFile);
}

/**
 * Loads every tasks T*.json of the suite in id order and checks ids are contiguous
 * from T01 with no gaps. Default suite is v0 (25 tasks).
 */
export function loadTasks(root: string = INDEX_ROOT, suite: SuiteId = "v0"): Task[] {
  const dir = join(root, suitePaths(suite).tasks);
  const files = readdirSync(dir)
    .filter((name) => /^T[0-9]{2}\.json$/.test(name))
    .sort();
  const tasks = files.map((name) => readJsonFile(join(dir, name), taskFile));
  tasks.forEach((task, index) => {
    const expected = `T${String(index + 1).padStart(2, "0")}`;
    if (task.id !== expected || files[index] !== `${expected}.json`) {
      throw new IndexError(
        "invalid_data",
        `${dir}: expected ${expected}.json with id ${expected}.`,
      );
    }
  });
  return tasks;
}

/** Loads the suite reference plan. Default suite is v0 (reference/plan.json). */
export function loadPlan(
  root: string = INDEX_ROOT,
  suite: SuiteId = "v0",
): Readonly<Record<string, PlanEntry>> {
  return readJsonFile(join(root, suitePaths(suite).plan), planFile).tasks;
}
