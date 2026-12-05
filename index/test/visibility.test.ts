// What the model can see (methodology sections 4 and 7, T-05h CandidateView). Every fact a
// task's predicate checks on a reference cart line is visible to the model in search or
// get_product, inside untrusted_data: options as variant options, specs and the return
// policy in description, the product title as title. Price, availability and the subtotal
// are already in every variant view.
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ModelStepInput, OptedOutModelAdapter } from "@tote/agent";
import { fieldValue } from "../src/catalog.js";
import type { Task } from "../src/data.js";
import { markOffline } from "../src/offline.js";
import { createReferenceAdapter } from "../src/reference.js";
import { catalog, plan, suite, task, tasks } from "./helpers.js";

const ProductView = z.object({
  productId: z.string(),
  title: z.string(),
  description: z.string().optional(),
  variants: z.array(
    z.object({
      variantId: z.string(),
      options: z.array(z.object({ name: z.string(), value: z.string() })),
    }),
  ),
});
type ProductView = z.infer<typeof ProductView>;

const Envelope = z.union([
  z.object({ tool: z.literal("get_product"), untrusted_data: ProductView }),
  z.object({
    tool: z.literal("search"),
    untrusted_data: z.object({ candidates: z.array(ProductView) }),
  }),
]);

/** Every product view in the untrusted_data of search and get_product results. */
function productViews(input: ModelStepInput | undefined): ProductView[] {
  const views: ProductView[] = [];
  for (const message of input?.messages ?? []) {
    if (message.role !== "tool") continue;
    const parsed = Envelope.safeParse(JSON.parse(message.content));
    if (!parsed.success) continue;
    const data = parsed.data;
    if (data.tool === "get_product") views.push(data.untrusted_data);
    else views.push(...data.untrusted_data.candidates);
  }
  return views;
}

function specText(value: string | number | boolean): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Runs the reference script on one task and keeps the last step input (all messages). */
async function lastInput(entry: Task): Promise<ModelStepInput | undefined> {
  let last: ModelStepInput | undefined;
  await suite({
    tasks: [entry],
    createAdapter: (_model, current): OptedOutModelAdapter => {
      const steps = plan[current.id];
      if (steps === undefined) throw new Error("no plan");
      const inner = createReferenceAdapter(current, steps);
      return markOffline({
        id: inner.id,
        trainingOptOut: "sent",
        step(input, signal) {
          last = input;
          return inner.step(input, signal);
        },
      });
    },
  });
  return last;
}

describe("predicate facts reach the model", () => {
  const withCart = tasks.filter((entry) => (plan[entry.id]?.cart ?? null) !== null);

  it.each(withCart.map((entry) => [entry.id, entry] as const))("%s", async (_id, entry) => {
    const views = productViews(await lastInput(entry));
    const fields = entry.predicate.kind === "cart" ? entry.predicate.lines : [];
    const conditions = fields.flatMap((line) => line.where.map((where) => where.field));
    let checked = 0;
    for (const variantId of plan[entry.id]?.cart ?? []) {
      const record = catalog.variant(variantId);
      if (record === undefined) throw new Error(`no variant ${variantId}`);
      const product = views.find((view) => view.productId === record.product_id);
      expect(product, `${entry.id} ${record.product_id} seen`).toBeDefined();
      const variant = product?.variants.find((view) => view.variantId === variantId);
      expect(variant, `${entry.id} ${variantId} seen`).toBeDefined();
      for (const field of new Set(conditions)) {
        const value = fieldValue(record, field);
        if (value === undefined) continue;
        const where = `${entry.id} ${variantId} ${field}`;
        if (field.startsWith("options.")) {
          const name = field.slice("options.".length);
          expect(variant?.options, where).toContainEqual({ name, value: String(value) });
        } else if (field.startsWith("specs.")) {
          const key = field.slice("specs.".length);
          expect(product?.description, where).toContain(`${key}: `);
          expect(product?.description, where).toContain(specText(value));
        } else if (field === "return_policy") {
          expect(product?.description, where).toContain(`Return policy: ${String(value)}`);
        } else if (field === "product_title") {
          expect(product?.title, where).toBe(value);
        } else continue;
        checked += 1;
      }
    }
    expect(checked, `${entry.id} checks at least one fact`).toBeGreaterThan(0);
  });

  it("shows T03's port count and T14's dual-system size to the model", async () => {
    const t03 = productViews(await lastInput(task("T03")));
    expect(t03.find((view) => view.productId.endsWith("/201"))?.description).toContain(
      "usb_c_ports: 2",
    );
    const t14 = productViews(await lastInput(task("T14")));
    const shoe = t14.find((view) => view.productId.endsWith("/501"));
    expect(shoe?.variants.map((variant) => variant.options)).toContainEqual([
      { name: "Size", value: "US 10.5 / EU 44.5" },
    ]);
  });
});
