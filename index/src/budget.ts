/**
 * Cost tracking and the hard budget cap (T-14 review finding 2).
 *
 * Before every model call the ledger charges that call's reserve: the worst case of one
 * HTTP attempt (an input bound read from the step's input size, capped by the model's
 * input limit, plus the model's own output limit, at the model's prices) times the
 * attempts the adapter may make. A call whose reserve does not fit under the cap is not
 * made, and the run stops. After the call the reserve is replaced by what the step cost;
 * a step that throws keeps its full reserve charged, since the provider may have billed
 * it, and so does a step that reports neither tokens nor a cost. A step that reports more
 * than its reserve stops the ledger, and so does any amount that is not a finite number of
 * at least 0, or a provider failure that is not model behavior (T-14d review findings 1
 * to 3). So spending stays under the cap as long as the price entry states the model's
 * real limits and rates.
 */
import {
  ModelAdapterError,
  type ModelStepInput,
  type ModelStepOutput,
  type OptedOutModelAdapter,
  type Usage,
} from "@tote/agent";
import { z } from "zod";
import type { ModelPrice } from "./config.js";

/** USD for token counts at a price, with the long-prompt rate above its threshold. */
export function costUsd(usage: Usage, price: ModelPrice): number {
  const long = price.longPrompt;
  const rates = long !== undefined && usage.inputTokens > long.aboveInputTokens ? long : price;
  return (
    (usage.inputTokens * rates.inputUsdPerMTok + usage.outputTokens * rates.outputUsdPerMTok) /
    1_000_000
  );
}

/** Tokens a provider may add per message and per request for roles and formatting. */
const PER_MESSAGE_OVERHEAD = 32;
const PER_REQUEST_OVERHEAD = 1024;

/**
 * An upper bound on the input tokens of one step: the UTF-8 bytes of its system prompt,
 * messages and tool definitions (a token of a byte-level tokenizer covers at least one
 * byte), plus fixed overhead per message and per request.
 */
export function inputTokenBound(input: ModelStepInput): number {
  const bytes = Buffer.byteLength(
    JSON.stringify({ system: input.system, messages: input.messages, tools: input.tools }),
    "utf8",
  );
  return bytes + PER_MESSAGE_OVERHEAD * (input.messages.length + 1) + PER_REQUEST_OVERHEAD;
}

/** The worst case of one HTTP attempt for this input. */
export function attemptWorstUsd(input: ModelStepInput, price: ModelPrice): number {
  return costUsd(
    {
      inputTokens: Math.min(inputTokenBound(input), price.maxInputTokensPerStep),
      outputTokens: price.maxOutputTokensPerStep,
    },
    price,
  );
}

/** Thrown by a metered adapter instead of making a call that could exceed the cap. */
export class BudgetStop extends Error {
  constructor(reason = "The next model call could exceed the budget cap, so it was not made.") {
    super(reason);
    this.name = "BudgetStop";
  }
}

/**
 * Why a ledger stopped: the cap ("budget"), an amount that is not a finite non-negative
 * number ("invalid_cost"), or a provider failure that is not model behavior
 * ("provider_failure").
 */
export type StopReason = "budget" | "invalid_cost" | "provider_failure";

/** Whether an amount is a usable USD figure: finite and not negative. */
function validAmount(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/** Spend of one whole run against its cap. Reserves count as spent until settled. */
export class Ledger {
  readonly capUsd: number;
  #spentUsd = 0;
  #stopReason: StopReason | undefined;

  constructor(capUsd: number) {
    this.capUsd = capUsd;
  }

  /** Settled spend plus the reserve of a call in flight. */
  get spentUsd(): number {
    return this.#spentUsd;
  }

  /** True once the ledger stopped for any reason; no further call or task starts. */
  get stopped(): boolean {
    return this.#stopReason !== undefined;
  }

  /** Why the ledger stopped, or undefined while it runs. The first reason is kept. */
  get stopReason(): StopReason | undefined {
    return this.#stopReason;
  }

  /**
   * Charges reserveUsd before a call. Refuses, and stops the ledger for good, when spent
   * plus reserveUsd would pass the cap, or when reserveUsd is not a usable amount.
   */
  charge(reserveUsd: number): boolean {
    if (this.stopped) return false;
    if (!validAmount(reserveUsd)) {
      this.stop("invalid_cost");
      return false;
    }
    if (this.#spentUsd + reserveUsd > this.capUsd) {
      this.stop("budget");
      return false;
    }
    this.#spentUsd += reserveUsd;
    return true;
  }

  /**
   * Replaces a charged reserve with the call's cost. A cost above the reserve means the
   * price entry understated a limit: it is charged in full and the ledger stops. A cost
   * that is not a usable amount (NaN, infinite, negative) leaves the reserve charged and
   * stops the ledger (T-14d review finding 2).
   */
  settle(reserveUsd: number, actualUsd: number): void {
    if (!validAmount(actualUsd)) {
      this.stop("invalid_cost");
      return;
    }
    this.#spentUsd += actualUsd - reserveUsd;
    if (actualUsd > reserveUsd) this.stop("budget");
  }

  /** Stops the ledger: no further call is admitted. The first reason is kept. */
  stop(reason: StopReason): void {
    this.#stopReason ??= reason;
  }
}

/** Per-run measurements of a metered adapter. */
export interface StepMeter {
  steps: number;
  /**
   * Steps charged their full reserve because their cost is unknown: steps that threw, and
   * steps that reported neither token usage nor a cost. A run with any of these is not
   * published (T-14d review findings 1 and 3).
   */
  failedSteps: number;
  inputTokens: number;
  outputTokens: number;
  /** Wall-clock time inside ModelAdapter.step(), tool execution excluded (EL). */
  inferenceMs: number;
  costUsd: number;
  /** ModelAdapterError code (or "unknown") of a provider failure that stopped the run. */
  providerFailure?: string;
}

/** Token counts a step must report: whole numbers, not negative. */
const StepUsage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

/** Provider adapter metrics (ProviderModelAdapter): HTTP attempts, token report, cost. */
const StepMetrics = z.object({
  attempts: z.number().int().positive(),
  tokens: z.object({ reported: z.boolean() }).optional(),
  cost: z.object({
    status: z.string(),
    credits: z.number().finite().nonnegative().optional(),
  }),
});

/**
 * ModelAdapterError codes that are the model's own behavior, scored as a failed task: the
 * output ran past its limit, was withheld, or could not be read as a turn, or the run's own
 * task time limit aborted the step. Every other code (auth, credits, wrong slug, no
 * endpoint, rate limit, provider outage, per-attempt timeouts) and any other error is a
 * provider failure: the run stops and is not published (T-14d review finding 3).
 */
const MODEL_BEHAVIOR: ReadonlySet<string> = new Set([
  "output_truncated",
  "content_filtered",
  "invalid_response",
  "aborted",
]);

/** The provider failure code of an error, or undefined when it is model behavior. */
function providerFailure(error: unknown): string | undefined {
  if (error instanceof BudgetStop) return undefined;
  if (error instanceof ModelAdapterError) {
    return MODEL_BEHAVIOR.has(error.code) ? undefined : error.code;
  }
  return "unknown";
}

/**
 * What a step cost: the token price or the provider's reported charge, whichever is
 * higher, plus each failed earlier attempt at its worst case. undefined when the step
 * reported neither tokens nor a cost: its cost is unknown.
 */
function stepCostUsd(
  output: ModelStepOutput,
  usage: z.infer<typeof StepUsage>,
  price: ModelPrice,
  attemptUsd: number,
  free: boolean,
): number | undefined {
  const tokens = costUsd(usage, price);
  const parsed = "metrics" in output ? StepMetrics.safeParse(output.metrics) : undefined;
  const metrics = parsed?.success === true ? parsed.data : undefined;
  const reported =
    metrics?.cost.status === "reported" && metrics.cost.credits !== undefined
      ? metrics.cost.credits
      : undefined;
  const noTokens =
    metrics?.tokens?.reported === false || (usage.inputTokens === 0 && usage.outputTokens === 0);
  if (!free && reported === undefined && noTokens) return undefined;
  // Earlier attempts of this step failed and may have been billed: count each at its worst.
  const retries = metrics === undefined ? 0 : metrics.attempts - 1;
  return Math.max(tokens, reported ?? 0) + retries * attemptUsd;
}

/**
 * Wraps an adapter so every step is charged its reserve first, then timed, counted and
 * settled at its cost. attempts is the adapter's HTTP attempts per step. The wrapper keeps
 * the inner adapter's id and trainingOptOut.
 */
export function meterAdapter(
  inner: OptedOutModelAdapter,
  price: ModelPrice,
  ledger: Ledger,
  attempts = 1,
  now: () => number = () => performance.now(),
): { readonly adapter: OptedOutModelAdapter; readonly meter: StepMeter } {
  const meter: StepMeter = {
    steps: 0,
    failedSteps: 0,
    inputTokens: 0,
    outputTokens: 0,
    inferenceMs: 0,
    costUsd: 0,
  };
  const free = price.inputUsdPerMTok === 0 && price.outputUsdPerMTok === 0;
  const keepReserve = (reserve: number): void => {
    meter.failedSteps += 1;
    meter.costUsd += reserve;
  };
  const adapter: OptedOutModelAdapter = {
    id: inner.id,
    trainingOptOut: inner.trainingOptOut,
    async step(input: ModelStepInput, signal: AbortSignal): Promise<ModelStepOutput> {
      const attemptUsd = attemptWorstUsd(input, price);
      const reserve = attemptUsd * attempts;
      if (!ledger.charge(reserve)) throw new BudgetStop();
      const started = now();
      let output: ModelStepOutput;
      try {
        output = await inner.step(input, signal);
      } catch (error) {
        // The provider may have billed a step that failed: its reserve stays charged.
        keepReserve(reserve);
        const failure = providerFailure(error);
        if (failure !== undefined) {
          meter.providerFailure ??= failure;
          ledger.stop("provider_failure");
        }
        throw error;
      } finally {
        meter.inferenceMs += now() - started;
      }
      const usage = StepUsage.safeParse(output.usage);
      if (!usage.success) {
        keepReserve(reserve);
        ledger.stop("invalid_cost");
        throw new BudgetStop("A model step reported token usage that is not a whole number.");
      }
      meter.steps += 1;
      meter.inputTokens += usage.data.inputTokens;
      meter.outputTokens += usage.data.outputTokens;
      const spent = stepCostUsd(output, usage.data, price, attemptUsd, free);
      if (spent === undefined) {
        // Neither tokens nor a cost reported: the reserve stays charged (finding 1).
        keepReserve(reserve);
        return output;
      }
      meter.costUsd += spent;
      ledger.settle(reserve, spent);
      const overran =
        usage.data.inputTokens > price.maxInputTokensPerStep ||
        usage.data.outputTokens > price.maxOutputTokensPerStep;
      if (overran) ledger.stop("budget");
      // A free (scripted) model that reports tokens is not the offline reference script.
      if (free && (usage.data.inputTokens > 0 || usage.data.outputTokens > 0)) {
        ledger.stop("budget");
        throw new BudgetStop("A model priced at 0 USD reported token usage; the run stopped.");
      }
      return output;
    },
  };
  return { adapter, meter };
}
