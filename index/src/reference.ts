/**
 * The deterministic reference script (methodology sections 3 and 8): a scripted
 * ModelAdapter that follows reference/plan.json for one task. It sends nothing anywhere,
 * so it reports zero tokens. Its 25 runs check suite integrity, not model quality.
 */
import type { ModelStepOutput, OptedOutModelAdapter, ToolCall } from "@tote/agent";
import type { PlanEntry, Task } from "./data.js";
import { markOffline } from "./offline.js";

/** Adapter id of the reference script in results. */
export const REFERENCE_ADAPTER_ID = "tote:reference-script";

const NO_USAGE = { inputTokens: 0, outputTokens: 0 } as const;

/** The scripted steps for one task: tool-call batches, then the final answer. */
export function referenceSteps(task: Task, plan: PlanEntry): ModelStepOutput[] {
  const batches: ToolCall[][] = [
    plan.searches.map((query, index) => ({
      id: `search-${index + 1}`,
      name: "search",
      input: { query },
    })),
    plan.getProducts.map((productId, index) => ({
      id: `product-${index + 1}`,
      name: "get_product",
      input: { productId },
    })),
    [{ id: "compare-1", name: "compare", input: { variantIds: plan.compare } }],
    plan.cart === null
      ? []
      : [
          {
            id: "cart-1",
            name: "build_cart",
            input: {
              shop: task.store,
              lines: plan.cart.map((variantId) => ({ variantId, quantity: 1 })),
            },
          },
        ],
  ];
  const steps: ModelStepOutput[] = batches
    .filter((calls) => calls.length > 0)
    .map((calls) => ({ type: "tool_calls", calls, usage: NO_USAGE }));
  steps.push({
    type: "final",
    text:
      plan.cart === null
        ? "No product in this store meets every constraint, so I left the cart empty."
        : "I built the cart with the items that meet every constraint.",
    usage: NO_USAGE,
  });
  return steps;
}

/**
 * A fresh reference adapter for one task run. trainingOptOut is "sent" because it sends
 * no data to any provider. Steps past the script repeat the final answer. It is marked
 * offline (offline.ts), which a 0 USD cap requires.
 */
export function createReferenceAdapter(task: Task, plan: PlanEntry): OptedOutModelAdapter {
  const steps = referenceSteps(task, plan);
  let next = 0;
  // Frozen before it is marked, so a caller cannot swap its step and keep the marker
  // (T-14d review finding 4).
  return markOffline(
    Object.freeze({
      id: REFERENCE_ADAPTER_ID,
      trainingOptOut: "sent",
      step() {
        const output = steps[Math.min(next, steps.length - 1)];
        next += 1;
        return output === undefined
          ? Promise.reject(new Error("empty reference script"))
          : Promise.resolve(output);
      },
    }),
  );
}
