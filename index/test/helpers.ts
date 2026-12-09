// Shared test data: the real catalog, tasks and plan from index/, and a suite
// runner with an injectable adapter factory and config.
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import type { ModelStepInput, ModelStepOutput, OptedOutModelAdapter } from "@tote/agent";
import { createCatalog } from "../src/catalog.js";
import { parseRunConfig, type RunConfig } from "../src/config.js";
import { INDEX_ROOT, loadCatalogFile, loadPlan, loadTasks, type Task } from "../src/data.js";
import { markOffline } from "../src/offline.js";
import {
  defaultAdapterFactory,
  runSuite,
  type AdapterFactory,
  type SuiteResult,
} from "../src/runner.js";

export const catalog = createCatalog(loadCatalogFile());
export const tasks = loadTasks();
export const plan = loadPlan();

/** The task with this id. Throws for an unknown id. */
export function task(id: string): Task {
  const found = tasks.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`no task ${id}`);
  return found;
}

/** A config with defaults, the reference model and the given overrides. */
export function config(overrides: Record<string, unknown> = {}): RunConfig {
  return parseRunConfig({
    label: "test",
    mode: "replay",
    models: [{ id: "reference-script", kind: "scripted" }],
    attempts: 1,
    ...overrides,
  });
}

/** Runs the suite over the real data. `trace` turns on the same capture `index:run --trace` uses. */
export function suite(
  options: {
    readonly config?: RunConfig;
    readonly tasks?: readonly Task[];
    readonly createAdapter?: AdapterFactory;
    readonly trace?: { readonly runId: string; readonly secrets: readonly string[] };
  } = {},
): Promise<SuiteResult> {
  return runSuite({
    config: options.config ?? config(),
    catalog,
    tasks: options.tasks ?? tasks,
    createAdapter: options.createAdapter ?? defaultAdapterFactory(plan),
    ...(options.trace !== undefined ? { trace: options.trace } : {}),
  });
}

/** One scripted step: sees the step input, returns the output. */
export type Step = (input: ModelStepInput) => ModelStepOutput;

/**
 * A scripted adapter that records every step input. Steps past the script answer "done".
 * offline (default true) marks it as an offline script, which the runner requires for a
 * "scripted" model or a 0 USD cap; pass false to get an adapter the runner must refuse.
 */
export function scripted(
  steps: readonly Step[],
  id = "fake:scripted",
  offline = true,
): { readonly adapter: OptedOutModelAdapter; readonly inputs: ModelStepInput[] } {
  const inputs: ModelStepInput[] = [];
  const adapter: OptedOutModelAdapter = {
    id,
    trainingOptOut: "sent",
    step(input) {
      inputs.push(input);
      const next = steps[inputs.length - 1];
      return Promise.resolve(
        next === undefined
          ? { type: "final", text: "done", usage: { inputTokens: 0, outputTokens: 0 } }
          : next(input),
      );
    },
  };
  return { adapter: offline ? markOffline(adapter) : adapter, inputs };
}

/** A step that makes the given tool calls with the given usage. */
export function calls(
  list: readonly (readonly [string, unknown])[],
  usage = { inputTokens: 0, outputTokens: 0 },
): Step {
  return () => ({
    type: "tool_calls",
    calls: list.map(([name, input], index) => ({ id: `c${String(index + 1)}`, name, input })),
    usage,
  });
}

/**
 * A new empty folder under results/raw/ (gitignored), so tests write only inside the
 * repository. Callers remove it when done.
 */
export function scratchDir(prefix: string): string {
  const base = join(INDEX_ROOT, "results", "raw");
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `.test-${prefix}-`));
}
