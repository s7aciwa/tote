/**
 * The Index runner: every configured model on every task, attempt by attempt, over the
 * replay backend. variant "tote" calls runAgent with the real ToteToolset. variant
 * "prompt_only" calls runPromptOnly (index/src/ablation.ts) and does not change the agent.
 * One fresh core client, vault, toolset and backend per task run. Scoring reads the
 * pre-cancel cart from the backend; then every live cart is cancelled and the cleanup
 * responses are discarded (methodology section 3).
 */
import {
  createOpenRouterAdapter,
  createToteTools,
  ModelAdapterError,
  readProviderKey,
  runAgent,
  type FetchFunction,
  type AgentEvent,
  type Constraint,
  type ConstraintResult,
  type ExtractionNote,
  type OptedOutModelAdapter,
  type ToolErrorCode,
  type ToteTool,
  type ToteToolset,
} from "@tote/agent";
import {
  createHandoffVault,
  createUcpClient,
  parseCartId,
  parseMoney,
  parseShopDomain,
} from "@tote/core";
import { runPromptOnly } from "./ablation.js";
import { Ledger, meterAdapter, type StopReason } from "./budget.js";
import type { Catalog } from "./catalog.js";
import type { ModelConfig, ModelPrice, RunConfig } from "./config.js";
import { attemptsPerStep, checkBudgetPolicy } from "./config.js";
import type { PlanEntry, Task } from "./data.js";
import { IndexError } from "./errors.js";
import { isOffline } from "./offline.js";
import type { ScoredLine } from "./predicate.js";
import { evaluatePredicate } from "./predicate.js";
import { createReferenceAdapter } from "./reference.js";
import { createReplayBackend, OFFLINE_AGENT_PROFILE_URL, type ReplaySearch } from "./replay.js";
import { assembleTrace, createTraceCapture, type RawTraceCheck, type TaskTrace } from "./trace.js";

/** Builds the adapter for one task run. */
export type AdapterFactory = (model: ModelConfig, task: Task) => OptedOutModelAdapter;

/** What the default factory needs for provider models. */
export interface ProviderDeps {
  /** Environment holding OPENROUTER_API_KEY (loaded from .env by bin.ts). */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Test seam: the HTTP layer of the provider adapter. Default: globalThis.fetch. */
  readonly fetch?: FetchFunction;
}

/**
 * The default factory: the reference script for "scripted" models, and an OpenRouter
 * adapter (data controls zdr: true and data_collection: "deny" on every request, set by
 * @tote/agent) for "provider" models with provider "openrouter". Other providers are
 * refused with live_runs_disabled. Without providers, every provider model is refused.
 * The CLI passes providers only with --allow-spend, and runSuite refuses provider models
 * while the cap is 0 before this is called.
 */
/**
 * Adds max_tokens to a JSON request body. The OpenRouter adapter has no maxTokens option.
 * It calls this fetch after it has already set provider data controls, so the cap is sent
 * without changing that package. A body that is not a JSON object is left unchanged.
 * A body that already names max_tokens is left unchanged.
 */
export function withMaxTokens(maxTokens: number, base: FetchFunction | undefined): FetchFunction {
  return (input, init) => {
    const call = base ?? globalThis.fetch;
    const raw = init?.body;
    if (typeof raw !== "string") return call(input, init);
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return call(input, init);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return call(input, init);
    }
    if (Object.prototype.hasOwnProperty.call(parsed, "max_tokens")) return call(input, init);
    return call(input, { ...init, body: JSON.stringify({ ...parsed, max_tokens: maxTokens }) });
  };
}

export function defaultAdapterFactory(
  plan: Readonly<Record<string, PlanEntry>>,
  providers?: ProviderDeps,
  prices?: Readonly<Record<string, ModelPrice>>,
): AdapterFactory {
  return (model, task) => {
    if (model.kind === "provider") {
      if (providers === undefined || model.provider !== "openrouter") {
        throw new IndexError(
          "live_runs_disabled",
          `Model ${model.id}: the Index runs provider models only through OpenRouter, with --allow-spend.`,
        );
      }
      let apiKey;
      try {
        apiKey = readProviderKey("openrouter", providers.env);
      } catch (error) {
        if (error instanceof ModelAdapterError) {
          throw new IndexError("invalid_config", "Set OPENROUTER_API_KEY in .env for this run.");
        }
        throw error;
      }
      const maxTokens = prices?.[model.id]?.maxTokens;
      const fetch =
        maxTokens === undefined ? providers.fetch : withMaxTokens(maxTokens, providers.fetch);
      return createOpenRouterAdapter({
        model: model.model,
        apiKey,
        retry: { maxAttempts: model.maxAttemptsPerStep },
        ...(fetch !== undefined ? { fetch } : {}),
      });
    }
    const entry = plan[task.id];
    if (entry === undefined) {
      throw new IndexError("invalid_data", `reference/plan.json has no entry for ${task.id}.`);
    }
    return createReferenceAdapter(task, entry);
  };
}

/** One tool execution as the toolset saw it. Holds no input or output data. */
export interface ToolLogEntry {
  readonly tool: string;
  readonly ok: boolean;
  readonly code?: ToolErrorCode;
}

/** The result of one task run. Holds no continue_url, cart id or product text. */
export interface RunRecord {
  readonly modelId: string;
  readonly modelKind: ModelConfig["kind"];
  readonly taskId: string;
  readonly group: number;
  readonly attempt: number;
  /**
   * "budget_stopped": the ledger stopped during this run (cap reached, or an invalid
   * cost). "provider_failed": a provider failure that is not model behavior stopped it
   * (providerFailure names the code). Only "scored" runs count in the metrics.
   */
  readonly status: "scored" | "budget_stopped" | "provider_failed";
  /** ModelAdapterError code of the provider failure, when status is "provider_failed". */
  readonly providerFailure?: string;
  readonly outcome: string;
  readonly pass: boolean;
  readonly cartBuilt: boolean;
  /** Whether every canonical variant is in the cart; null when the task has none. */
  readonly canonicalMatch: boolean | null;
  readonly cart: readonly ScoredLine[];
  readonly failures: readonly string[];
  readonly steps: number;
  /** Model steps that threw; each is charged its full reserve in costUsd. */
  readonly failedSteps: number;
  readonly toolCalls: number;
  readonly tools: readonly ToolLogEntry[];
  readonly extractionNotes: readonly ExtractionNote[];
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    /** ModelStepOutput.usage has no thinking count; adapters fold it into output. */
    readonly thinking: null;
  };
  readonly inferenceMs: number;
  readonly costUsd: number;
  /**
   * How the replay backend answered: hits (search and get_product answered from the
   * catalog, an empty search included), misses, simulated cart calls, and every search
   * with its query, page size and result count.
   */
  readonly replay: {
    readonly hits: number;
    readonly misses: number;
    readonly simulated: number;
    readonly searches: readonly ReplaySearch[];
  };
}

/** Everything one suite run needs. */
export interface SuiteInput {
  readonly config: RunConfig;
  readonly catalog: Catalog;
  readonly tasks: readonly Task[];
  readonly createAdapter: AdapterFactory;
  /** Called after each task run, for progress output. */
  readonly onRun?: (record: RunRecord) => void;
  /**
   * When set, each task run records a scrubbed trace. The run id is the directory name
   * the caller will write the files under.
   */
  readonly trace?: { readonly runId: string; readonly secrets: readonly string[] };
}

/** Why a suite run is not publishable. */
export type IncompleteReason = StopReason | "failed_steps";

/** The result of one suite run. */
export interface SuiteResult {
  readonly runs: readonly RunRecord[];
  /**
   * False when the run is not publishable: the ledger stopped (cap, invalid cost or a
   * provider failure) or a step was charged without a known cost (failedSteps above 0).
   * writeAggregate then writes to results/partial/, never to results/aggregates/.
   */
  readonly complete: boolean;
  /** Why complete is false; absent when complete. */
  readonly incompleteReason?: IncompleteReason;
  readonly spentUsd: number;
  readonly capUsd: number;
  /** One trace per task run when input.trace was set, otherwise empty. */
  readonly traces: readonly TaskTrace[];
}

/** A toolset that records each tool's ok flag and error code. Behaviour is unchanged. */
function recordingTools(tools: ToteToolset, log: ToolLogEntry[]): ToteToolset {
  const wrap = <I, O>(tool: ToteTool<I, O>): ToteTool<I, O> => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    async execute(input, context) {
      const result = await tool.execute(input, context);
      log.push(
        result.ok
          ? { tool: tool.name, ok: true }
          : { tool: tool.name, ok: false, code: result.error.code },
      );
      return result;
    },
  });
  return {
    search: wrap(tools.search),
    get_product: wrap(tools.get_product),
    compare: wrap(tools.compare),
    build_cart: wrap(tools.build_cart),
    start_checkout: wrap(tools.start_checkout),
  };
}

/** The task's structured constraints in agent form. */
function taskConstraints(task: Task): Constraint[] {
  return (task.constraints ?? []).map((entry) => {
    const max = parseMoney({ amount: entry.amount, currency: entry.currency });
    if (!max.ok) throw new IndexError("invalid_data", `${task.id}: max_price does not parse.`);
    return { kind: "max_price", max: max.value };
  });
}

async function runTask(
  input: SuiteInput,
  model: ModelConfig,
  task: Task,
  attempt: number,
  ledger: Ledger,
  price: ModelPrice,
): Promise<{ readonly record: RunRecord; readonly trace?: TaskTrace }> {
  const shop = parseShopDomain(task.store);
  if (!shop.ok) throw new IndexError("invalid_data", `${task.id}: store does not parse.`);
  const backend = createReplayBackend(input.catalog);
  const ucp = createUcpClient({
    auth: { tier: "anonymous" },
    endpointPolicy: { mode: "offline" },
    transport: backend.transport,
    agentProfileUrl: OFFLINE_AGENT_PROFILE_URL,
  });
  const log: ToolLogEntry[] = [];
  const vault = createHandoffVault();
  // The prompt-only loop logs every call itself, including search and get_product.
  // The tote arm uses the wrapped toolset, which logs inside execute.
  const rawTools = createToteTools({ ucp, vault });
  const tools = recordingTools(rawTools, log);
  const inner = input.createAdapter(model, task);
  // a scripted model, and any model under a 0 USD cap, must get the
  // offline reference script itself, whatever the label or the factory.
  if ((model.kind === "scripted" || ledger.capUsd <= 0) && !isOffline(inner)) {
    throw new IndexError(
      "budget_required",
      `Model ${model.id}: only the offline reference script may run as "scripted" or under a 0 USD cap.`,
    );
  }
  const capture = input.trace !== undefined ? createTraceCapture() : undefined;
  const { adapter, meter } = meterAdapter(
    capture !== undefined ? capture.wrap(inner) : inner,
    price,
    ledger,
    attemptsPerStep(model),
  );
  let toolCalls = 0;
  const onEvent = (event: AgentEvent): void => {
    if (event.type === "tool_call") toolCalls += 1;
  };
  const { limits } = input.config;
  const runLimits = {
    maxSteps: limits.maxSteps,
    maxToolCalls: limits.maxToolCalls,
    timeoutMs: limits.taskTimeoutMs,
  };
  const result =
    model.variant === "prompt_only"
      ? await runPromptOnly({
          prompt: task.prompt,
          model: adapter,
          shopScope: {
            configuredShops: [shop.value],
            defaultSearchTarget: { kind: "shop", shop: shop.value },
          },
          ucp,
          vault,
          tools: rawTools,
          limits: runLimits,
          onEvent,
          onTool: (entry) => log.push(entry),
        })
      : await runAgent({
          task: { prompt: task.prompt, constraints: taskConstraints(task) },
          model: adapter,
          shopScope: {
            configuredShops: [shop.value],
            defaultSearchTarget: { kind: "shop", shop: shop.value },
          },
          tools,
          limits: runLimits,
          overridePolicy: { mode: "deny" },
          onEvent,
        });
  const stopReason = ledger.stopReason;
  // Pre-cancel cart: every cart the store still holds, read before cleanup.
  const live = backend.liveCarts();
  const cart = live.flatMap((entry) => entry.lines);
  for (const entry of live) {
    const id = parseCartId(entry.cartId);
    if (!id.ok) continue;
    try {
      await ucp.cancelCart(shop.value, id.value);
    } catch {
      // Cleanup responses are never scored (methodology section 3).
    }
  }
  const score = evaluatePredicate(task.predicate, cart, input.catalog);
  const canonical = task.canonicalVariants;
  const count = (outcome: string): number =>
    backend.calls.filter((call) => call.outcome === outcome).length;
  const calls = capture?.finish() ?? [];
  const record: RunRecord = {
    modelId: model.id,
    modelKind: model.kind,
    taskId: task.id,
    group: task.group,
    attempt,
    status:
      stopReason === undefined
        ? "scored"
        : stopReason === "provider_failure"
          ? "provider_failed"
          : "budget_stopped",
    ...(meter.providerFailure !== undefined ? { providerFailure: meter.providerFailure } : {}),
    outcome: result.outcome,
    pass: score.pass,
    cartBuilt: score.cartBuilt,
    canonicalMatch:
      canonical === null
        ? null
        : canonical.every((id) => cart.some((line) => line.variantId === id)),
    cart,
    failures: score.failures,
    steps: meter.steps,
    failedSteps: meter.failedSteps,
    toolCalls,
    tools: log,
    extractionNotes: result.extractionNotes,
    tokens: { input: meter.inputTokens, output: meter.outputTokens, thinking: null },
    inferenceMs: meter.inferenceMs,
    costUsd: meter.costUsd,
    replay: {
      hits: count("hit"),
      misses: count("miss"),
      simulated: count("simulated"),
      searches: backend.calls.flatMap((call) => (call.search !== undefined ? [call.search] : [])),
    },
  };
  if (input.trace === undefined) return { record };
  const checks: RawTraceCheck[] = result.constraintResults.flatMap((entry: ConstraintResult) =>
    entry.checks.map((check) => ({
      ...(entry.variantId !== undefined ? { variantId: entry.variantId } : {}),
      status: check.status,
      constraint: check.constraint,
      evidence: check.evidence,
    })),
  );
  return {
    record,
    trace: assembleTrace(
      {
        runId: input.trace.runId,
        modelId: model.id,
        taskId: task.id,
        attempt,
        prompt: task.prompt,
        calls,
        checks,
        cart,
        costUsd: record.costUsd,
        tokens: record.tokens,
        inferenceMs: record.inferenceMs,
      },
      input.trace.secrets,
    ),
  };
}

/** The suite result: publishable only with no ledger stop and no failed step. */
function suiteResult(
  runs: readonly RunRecord[],
  ledger: Ledger,
  traces: readonly TaskTrace[],
): SuiteResult {
  const reason: IncompleteReason | undefined =
    ledger.stopReason ?? (runs.some((run) => run.failedSteps > 0) ? "failed_steps" : undefined);
  return {
    runs,
    complete: reason === undefined,
    ...(reason !== undefined ? { incompleteReason: reason } : {}),
    spentUsd: ledger.spentUsd,
    capUsd: ledger.capUsd,
    traces,
  };
}

/**
 * Runs the suite. Checks the budget policy before the first call (a cap of 0 admits only
 * the scripted reference). Order: model, then attempt, then task, so a budget stop leaves
 * whole attempts behind it. Once the ledger refuses a call, no further task run starts.
 */
export async function runSuite(input: SuiteInput): Promise<SuiteResult> {
  const prices = checkBudgetPolicy(input.config);
  const ledger = new Ledger(input.config.budgetUsd);
  const runs: RunRecord[] = [];
  const traces: TaskTrace[] = [];
  for (const model of input.config.models) {
    const price = prices.get(model.id);
    if (price === undefined) throw new IndexError("budget_required", `No price for ${model.id}.`);
    for (let attempt = 1; attempt <= input.config.attempts; attempt += 1) {
      for (const task of input.tasks) {
        if (ledger.stopped) return suiteResult(runs, ledger, traces);
        const outcome = await runTask(input, model, task, attempt, ledger, price);
        runs.push(outcome.record);
        if (outcome.trace !== undefined) traces.push(outcome.trace);
        input.onRun?.(outcome.record);
      }
    }
  }
  return suiteResult(runs, ledger, traces);
}
