/**
 * Scoring per methodology section 6: TSR (95% Wilson CI), CMR, CVR, FAR, RC on scored
 * runs, and SE, TE, EL, IC as means per task run, plus the six-group breakdown. The
 * aggregate is the JSON the site reads; its format is documented in index/README.md.
 */
import { z } from "zod";
import type { ModelConfig } from "./config.js";
import type { Task } from "./data.js";
import { IndexError } from "./errors.js";
import type { IncompleteReason, RunRecord, SuiteResult } from "./runner.js";

/**
 * Format version of the aggregate JSON. Version 3 adds `repro` on each run. Version 2
 * files, which have no `repro`, still parse (readAggregate).
 */
export const AGGREGATE_SCHEMA_VERSION = 3;

/** The six constraint groups of suite v0 (methodology section 6, task group breakdown table). */
export const GROUPS: readonly { readonly group: number; readonly name: string }[] = [
  { group: 1, name: "Exact Attributes" },
  { group: 2, name: "Budget & Subtotals" },
  { group: 3, name: "Variants & Stock" },
  { group: 4, name: "Multi-Item Kits" },
  { group: 5, name: "Negative Constraints" },
  { group: 6, name: "Impossible Tasks" },
];

/** The eight constraint groups of suite v1. v0 aggregates keep GROUPS. */
export const GROUPS_V1: readonly { readonly group: number; readonly name: string }[] = [
  { group: 1, name: "Exact attributes" },
  { group: 2, name: "Price boundaries" },
  { group: 3, name: "Size systems" },
  { group: 4, name: "Inventory" },
  { group: 5, name: "Missing metadata" },
  { group: 6, name: "Multi-item kits" },
  { group: 7, name: "Negative constraints" },
  { group: 8, name: "Impossible tasks" },
];

/** Failure categories counted on v1 aggregates, from the predicate and the failure text. */
export const FAILURE_CATEGORY_NAMES = [
  "size",
  "budget",
  "currency",
  "stock",
  "return_policy",
  "missing_metadata",
  "multi_item",
  "negative",
  "other",
] as const;

/** One v1 failure category. */
export type FailureCategory = (typeof FAILURE_CATEGORY_NAMES)[number];

/** A rate in percent with a 95% interval. */
export interface RateInterval {
  readonly rate: number | null;
  readonly ci95: readonly [number, number] | null;
}

/** A count over a denominator; percent is null when the denominator is 0 (N/A). */
export interface Rate {
  readonly k: number;
  readonly n: number;
  readonly percent: number | null;
}

/** Per-model metrics. */
export interface ModelMetrics {
  readonly tsr: Rate & { readonly ci95: readonly [number, number] | null };
  readonly cmr: Rate;
  readonly cvr: Rate;
  readonly far: Rate;
  /** null when fewer than 3 attempts ran for every task. */
  readonly rc: Rate | null;
  readonly se: { readonly meanToolCalls: number | null };
  readonly te: {
    readonly meanInputTokens: number | null;
    readonly meanOutputTokens: number | null;
    readonly meanThinkingTokens: null;
  };
  readonly el: { readonly meanInferenceSeconds: number | null; readonly mode: "replay" };
  readonly ic: { readonly totalUsd: number; readonly meanUsdPerTask: number | null };
}

/** A point estimate and, when the method calls for one, its 95% interval. */
export interface PairedEstimate {
  readonly delta: number | null;
  readonly ci95: readonly [number, number] | null;
}

/**
 * Arm A (tote) minus arm B (prompt-only) on the same tasks.
 *
 * `deltaTsr` is the attempt-1 pass-rate difference, a proportion. `newcombe95` is the
 * Newcombe method 10 paired Wilson interval for that difference (Newcombe 1998, Statistics
 * in Medicine 17:2635-2650). `mcnemarP` is the two-sided exact McNemar p-value on the
 * discordant attempt-1 pairs: b is A pass and B fail, c is A fail and B pass.
 *
 * `deltaPassAt1`, `deltaSe` and `deltaIc` also carry a paired cluster bootstrap 95%
 * interval: tasks are drawn with replacement, and every paired attempt of a drawn task is
 * kept. The generator is a fixed-seed Numerical Recipes LCG.
 */
export interface PairedAblation {
  readonly armA: string;
  readonly armB: string;
  readonly discordant: { readonly b: number; readonly c: number };
  readonly mcnemarP: number;
  readonly deltaTsr: number | null;
  readonly newcombe95: readonly [number, number] | null;
  readonly deltaPassAt1: PairedEstimate;
  readonly deltaCvr: number | null;
  readonly deltaFar: number | null;
  readonly deltaSe: PairedEstimate;
  readonly deltaTe: { readonly input: number | null; readonly output: number | null };
  readonly deltaEl: number | null;
  readonly deltaIc: PairedEstimate;
  readonly bootstrap: { readonly draws: number; readonly seed: number };
}

/** Pass detail of one task for one model. */
export interface TaskDetail {
  readonly taskId: string;
  readonly group: number;
  /** Pass per attempt, attempt 1 first; null for an attempt that was not scored. */
  readonly passByAttempt: readonly (boolean | null)[];
  readonly cartBuilt: boolean | null;
  readonly canonicalMatch: boolean | null;
}

/**
 * One model's entry in the aggregate, in the run schema the site reads
 * (site/src/lib/leaderboard.ts, AggregateRun). Rates are percentages with one decimal.
 * detail holds the counts and per-task results the site does not read.
 */
export interface AggregateRun {
  readonly runId: string;
  readonly modelId: string;
  readonly displayName: string;
  readonly provider: string;
  readonly effort: string;
  /** "reference": the scripted reference script, a suite integrity check. */
  readonly kind: "reference" | "model";
  readonly mode: "replay";
  readonly generatedAt: string;
  readonly tasksTotal: number;
  readonly attempts: number;
  readonly metrics: {
    readonly tsr: {
      readonly rate: number | null;
      readonly passed: number;
      readonly total: number;
      readonly ci95: readonly [number, number] | null;
    };
    readonly cmr: {
      readonly rate: number | null;
      readonly matched: number;
      readonly total: number;
    };
    /** null is N/A: no non-empty cart on tasks 01 to 22. */
    readonly cvr: number | null;
    readonly far: number | null;
    /** null when fewer than 3 attempts ran. */
    readonly rc: number | null;
    /** Mean tool executions per task run. */
    readonly se: number | null;
    /** Mean tokens per task run. thinking is 0 for the scripted reference, else null. */
    readonly te: {
      readonly prompt: number | null;
      readonly completion: number | null;
      readonly thinking: number | null;
    };
    /** Mean seconds inside ModelAdapter.step() per task run, offline replay. */
    readonly el: number | null;
    /** Mean USD per task run. */
    readonly ic: number | null;
  };
  readonly groups: readonly {
    readonly id: string;
    readonly name: string;
    readonly passed: number;
    readonly total: number;
    readonly rate: number | null;
  }[];
  /** Present on version 3 aggregates. The site reads the model row from here. */
  readonly repro: RunRepro;
  readonly detail: {
    readonly modelKind: "scripted" | "provider";
    readonly counts: {
      readonly cvr: { readonly k: number; readonly n: number };
      readonly far: { readonly k: number; readonly n: number };
      readonly rc: { readonly k: number; readonly n: number } | null;
    };
    readonly icTotalUsd: number;
    readonly groupTasks: Readonly<Record<string, readonly string[]>>;
    readonly tasks: readonly TaskDetail[];
    /**
     * Present when this model is one arm of a paired ablation. Arm A is the tote arm and
     * arm B is the prompt-only arm. Deltas are arm A minus arm B.
     */
    readonly ablation?: PairedAblation;
    /** Present on suite v1. pass@1 and pass^k with intervals, plus the CVR bootstrap. */
    readonly reliability?: {
      readonly passAt1: RateInterval;
      readonly passHat1: RateInterval;
      readonly passHat3: RateInterval | null;
      readonly passHat5: RateInterval | null;
      readonly consistencyGap: number | null;
      /** Cluster bootstrap of per-task violation rates across attempts, in percent. */
      readonly cvrCi95: readonly [number, number] | null;
    };
    /** Present on suite v1. Counts of attempt-1 failures by constraint kind. */
    readonly failureCategories?: Readonly<Record<FailureCategory, number>>;
  };
}

/** The aggregate JSON of one run: an envelope with runs, as the site reads it. */
export interface Aggregate {
  readonly schemaVersion: number;
  /** "reference": every model is the scripted reference script, not a model result. */
  readonly kind: "reference" | "model";
  readonly label: string;
  readonly note: string;
  readonly generatedOn: string;
  readonly suite: {
    readonly name: "Agent Shopping Index";
    readonly version: "v0" | "v1";
    readonly mode: "replay";
    readonly tasks: number;
    readonly attempts: number;
  };
  readonly complete: boolean;
  /** Why complete is false (budget, invalid_cost, provider_failure, failed_steps). */
  readonly incompleteReason?: IncompleteReason;
  readonly budget: { readonly capUsd: number; readonly spentUsd: number };
  readonly runs: readonly AggregateRun[];
}

/**
 * Where a published row came from. The site reads this object. It is absent on a
 * version 2 aggregate, which stays readable.
 */
export interface RunRepro {
  /** Exact model id sent to the provider. Null for the offline reference script. */
  readonly apiModelId: string | null;
  /** "OpenRouter", "Anthropic", "OpenAI", "Google", or "offline". */
  readonly providerRoute: string;
  /** UTC calendar date of the run, YYYY-MM-DD. */
  readonly runDate: string;
  /** Repo path of the config file, for example index/config/v0-openrouter.json. */
  readonly configPath: string;
  /** Product data source. v0 publishes the synthetic catalog only. */
  readonly catalog: "synthetic";
  /** Repo path of the public per-task JSONL, or null when that run was not exported. */
  readonly publicResultsPath: string | null;
}

/** Leaderboard labels of a model, from its config entry, with defaults by kind. */
export interface ModelLabels {
  readonly displayName: string;
  readonly provider: string;
  readonly effort: string;
}

/** The provider route of a configured model. "offline" when nothing is sent to an API. */
export function providerRoute(model: ModelConfig | undefined): string {
  if (model === undefined || model.kind === "scripted") return "offline";
  switch (model.provider) {
    case "openrouter":
      return "OpenRouter";
    case "anthropic":
      return "Anthropic";
    case "openai":
      return "OpenAI";
    case "google":
      return "Google";
  }
}

/** The model id the adapter sends. Null for the offline reference script. */
export function apiModelId(model: ModelConfig | undefined): string | null {
  if (model === undefined || model.kind === "scripted") return null;
  return model.model;
}

/** The labels of a configured model (config.ts), defaults applied. */
export function modelLabels(model: ModelConfig | undefined, modelId: string): ModelLabels {
  if (model === undefined || model.kind === "scripted") {
    return {
      displayName: model?.displayName ?? "Reference script",
      provider: "Tote offline replay",
      effort: model?.effort ?? "deterministic",
    };
  }
  return {
    displayName: model.displayName ?? modelId,
    provider: model.provider,
    effort: model.effort ?? "default",
  };
}

/** Rounds to one decimal. */
function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function rate(k: number, n: number): Rate {
  return { k, n, percent: n === 0 ? null : round1((k / n) * 100) };
}

/** Quantile of the standard normal used by every 95% Wilson interval here. */
const WILSON_Z = 1.959963984540054;

/** 95% Wilson score interval for k of n, as a proportion. Null when n is 0. */
function wilsonProportion(k: number, n: number): readonly [number, number] | null {
  if (n <= 0) return null;
  const z2 = WILSON_Z * WILSON_Z;
  const p = k / n;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const half = (WILSON_Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

/** 95% Wilson score interval for k of n, in percent with one decimal; null when n is 0. */
export function wilson95(k: number, n: number): readonly [number, number] | null {
  const interval = wilsonProportion(k, n);
  if (interval === null) return null;
  return [round1(interval[0] * 100), round1(interval[1] * 100)];
}

function mean(values: readonly number[], digits: number): number | null {
  if (values.length === 0) return null;
  const factor = 10 ** digits;
  return (
    Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * factor) / factor
  );
}

const isSatisfiable = (task: Task): boolean => task.predicate.kind === "cart";

/** Metrics for one model's scored runs. */
export function modelMetrics(
  runs: readonly RunRecord[],
  tasks: readonly Task[],
  attempts: number,
  suiteVersion: "v0" | "v1" = "v0",
): ModelMetrics {
  const scored = runs.filter((run) => run.status === "scored");
  const first = new Map(scored.filter((run) => run.attempt === 1).map((run) => [run.taskId, run]));
  const firstOf = (task: Task): RunRecord | undefined => first.get(task.id);

  const passed = tasks.filter((task) => firstOf(task)?.pass === true).length;
  const canonicalTasks = tasks.filter(
    (task) => isSatisfiable(task) && task.canonicalVariants !== null,
  );
  const canonical = canonicalTasks.filter((task) => firstOf(task)?.canonicalMatch === true).length;
  const built = tasks.filter((task) => isSatisfiable(task) && firstOf(task)?.cartBuilt === true);
  const violated = built.filter((task) => firstOf(task)?.pass !== true).length;
  const impossible =
    suiteVersion === "v1"
      ? tasks.filter((task) => task.group === 8)
      : tasks.filter((task) => !isSatisfiable(task));
  const falseActions = impossible.filter((task) => firstOf(task)?.cartBuilt === true).length;

  let rc: Rate | null = null;
  if (attempts >= 3) {
    const allThree = tasks.filter((task) =>
      [1, 2, 3].every((attempt) =>
        scored.some((run) => run.taskId === task.id && run.attempt === attempt && run.pass),
      ),
    ).length;
    const covered = tasks.every((task) =>
      [1, 2, 3].every((attempt) =>
        scored.some((run) => run.taskId === task.id && run.attempt === attempt),
      ),
    );
    rc = covered ? rate(allThree, tasks.length) : null;
  }

  const totalUsd = scored.reduce((sum, run) => sum + run.costUsd, 0);
  return {
    tsr: { ...rate(passed, tasks.length), ci95: wilson95(passed, tasks.length) },
    cmr: rate(canonical, canonicalTasks.length),
    cvr: rate(violated, built.length),
    far: rate(falseActions, impossible.length),
    rc,
    se: {
      meanToolCalls: mean(
        scored.map((run) => run.toolCalls),
        2,
      ),
    },
    te: {
      meanInputTokens: mean(
        scored.map((run) => run.tokens.input),
        1,
      ),
      meanOutputTokens: mean(
        scored.map((run) => run.tokens.output),
        1,
      ),
      meanThinkingTokens: null,
    },
    el: {
      meanInferenceSeconds: mean(
        scored.map((run) => run.inferenceMs / 1000),
        2,
      ),
      mode: "replay",
    },
    ic: {
      totalUsd: Math.round(totalUsd * 1_000_000) / 1_000_000,
      meanUsdPerTask: mean(
        scored.map((run) => run.costUsd),
        6,
      ),
    },
  };
}

/** Bootstrap resamples. Each resample draws task ids with replacement. */
export const ABLATION_BOOTSTRAP_DRAWS = 10_000;

/**
 * Seed of the bootstrap LCG (Numerical Recipes: state = 1664525 * state + 1013904223).
 * The same runs always produce the same interval.
 */
export const ABLATION_BOOTSTRAP_SEED = 20_261_209;

/**
 * Two-sided exact McNemar p-value. b is arm A pass and arm B fail. c is the reverse.
 * The p-value is twice the lower tail of Binomial(b + c, 0.5), and at most 1.
 * With no discordant pairs the p-value is 1. 6 versus 0 is 0.03125.
 */
export function mcnemarExactP(b: number, c: number): number {
  const n = b + c;
  if (!Number.isInteger(n) || n < 0 || !Number.isInteger(b) || !Number.isInteger(c)) return 1;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  let term = 2 ** -n;
  let sum = term;
  for (let index = 0; index < k; index += 1) {
    term *= (n - index) / (index + 1);
    sum += term;
  }
  return Math.min(1, 2 * sum);
}

/**
 * Newcombe method 10 paired Wilson 95% interval for p(A) - p(B).
 * The four counts are both pass, A only, B only, and both fail.
 * Method 10 is method 8 with a continuity correction on the phi coefficient: the
 * numerator eh - fg is shrunk toward 0 by n/2. Returns null when n is 0.
 */
export function newcombePaired95(
  bothPass: number,
  aOnly: number,
  bOnly: number,
  bothFail: number,
): readonly [number, number] | null {
  const n = bothPass + aOnly + bOnly + bothFail;
  if (n <= 0) return null;
  const passedA = bothPass + aOnly;
  const passedB = bothPass + bOnly;
  const p1 = passedA / n;
  const p2 = passedB / n;
  const first = wilsonProportion(passedA, n);
  const second = wilsonProportion(passedB, n);
  if (first === null || second === null) return null;
  const denom = passedA * (bOnly + bothFail) * passedB * (aOnly + bothFail);
  let phi = 0;
  if (denom > 0) {
    let numerator = bothPass * bothFail - aOnly * bOnly;
    if (numerator > 0) numerator = Math.max(numerator - n / 2, 0);
    else if (numerator < 0) numerator = Math.min(numerator + n / 2, 0);
    phi = numerator / Math.sqrt(denom);
  }
  const lowerWidth = Math.sqrt(
    Math.max(
      0,
      (p1 - first[0]) ** 2 - 2 * phi * (p1 - first[0]) * (second[1] - p2) + (second[1] - p2) ** 2,
    ),
  );
  const upperWidth = Math.sqrt(
    Math.max(
      0,
      (first[1] - p1) ** 2 - 2 * phi * (first[1] - p1) * (p2 - second[0]) + (p2 - second[0]) ** 2,
    ),
  );
  const delta = p1 - p2;
  return [Math.max(-1, delta - lowerWidth), Math.min(1, delta + upperWidth)];
}

interface AttemptPair {
  readonly taskId: string;
  readonly attempt: number;
  readonly passA: boolean;
  readonly passB: boolean;
  readonly seA: number;
  readonly seB: number;
  readonly icA: number;
  readonly icB: number;
  readonly elA: number;
  readonly elB: number;
  readonly inA: number;
  readonly inB: number;
  readonly outA: number;
  readonly outB: number;
}

function pairKey(taskId: string, attempt: number): string {
  return `${taskId}\u0000${String(attempt)}`;
}

function scoredByKey(runs: readonly RunRecord[]): Map<string, RunRecord> {
  const map = new Map<string, RunRecord>();
  for (const run of runs) {
    if (run.status !== "scored") continue;
    map.set(pairKey(run.taskId, run.attempt), run);
  }
  return map;
}

function meanOrNull(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function rateDelta(left: Rate, right: Rate): number | null {
  if (left.n === 0 || right.n === 0) return null;
  return left.k / left.n - right.k / right.n;
}

/** Numerical Recipes LCG. Returns values in [0, 1). */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function percentile(sorted: readonly number[], p: number): number {
  const last = sorted.length - 1;
  const first = sorted[0] ?? 0;
  if (last <= 0) return first;
  const index = last * p;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  const left = sorted[low] ?? first;
  const right = sorted[high] ?? left;
  return left + (right - left) * (index - low);
}

function clusterInterval(
  clusters: readonly (readonly number[])[],
  draws: number,
  seed: number,
): readonly [number, number] | null {
  if (clusters.length === 0 || draws <= 0) return null;
  const random = lcg(seed);
  const samples: number[] = [];
  for (let draw = 0; draw < draws; draw += 1) {
    let sum = 0;
    let count = 0;
    for (let pick = 0; pick < clusters.length; pick += 1) {
      const cluster = clusters[Math.floor(random() * clusters.length)];
      if (cluster === undefined) continue;
      for (const value of cluster) {
        sum += value;
        count += 1;
      }
    }
    samples.push(count === 0 ? 0 : sum / count);
  }
  samples.sort((left, right) => left - right);
  return [percentile(samples, 0.025), percentile(samples, 0.975)];
}

function estimate(
  values: readonly number[],
  clusters: readonly (readonly number[])[],
  draws: number,
  seed: number,
): PairedEstimate {
  return { delta: meanOrNull(values), ci95: clusterInterval(clusters, draws, seed) };
}

/**
 * Paired comparison of two arms. Runs that are not scored, and a task attempt present on
 * only one arm, are left out of the pairs. Attempt-1 TSR uses tasks whose attempt 1 was
 * scored on both arms. CVR and FAR use the same definitions as modelMetrics.
 */
export function pairedAblation(
  runsA: readonly RunRecord[],
  runsB: readonly RunRecord[],
  tasks: readonly Task[],
  options?: { readonly draws?: number; readonly seed?: number },
): PairedAblation {
  const draws = options?.draws ?? ABLATION_BOOTSTRAP_DRAWS;
  const seed = options?.seed ?? ABLATION_BOOTSTRAP_SEED;
  const left = scoredByKey(runsA);
  const right = scoredByKey(runsB);
  const byTask = new Map<string, AttemptPair[]>();
  let bothPass = 0;
  let aOnly = 0;
  let bOnly = 0;
  let bothFail = 0;
  for (const task of tasks) {
    const pairs: AttemptPair[] = [];
    const attempts = new Set<number>();
    for (const run of runsA)
      if (run.taskId === task.id && run.status === "scored") attempts.add(run.attempt);
    for (const run of runsB)
      if (run.taskId === task.id && run.status === "scored") attempts.add(run.attempt);
    for (const attempt of [...attempts].sort((a, b) => a - b)) {
      const runA = left.get(pairKey(task.id, attempt));
      const runB = right.get(pairKey(task.id, attempt));
      if (runA === undefined || runB === undefined) continue;
      pairs.push({
        taskId: task.id,
        attempt,
        passA: runA.pass,
        passB: runB.pass,
        seA: runA.toolCalls,
        seB: runB.toolCalls,
        icA: runA.costUsd,
        icB: runB.costUsd,
        elA: runA.inferenceMs / 1000,
        elB: runB.inferenceMs / 1000,
        inA: runA.tokens.input,
        inB: runB.tokens.input,
        outA: runA.tokens.output,
        outB: runB.tokens.output,
      });
      if (attempt !== 1) continue;
      if (runA.pass && runB.pass) bothPass += 1;
      else if (runA.pass && !runB.pass) aOnly += 1;
      else if (!runA.pass && runB.pass) bOnly += 1;
      else bothFail += 1;
    }
    if (pairs.length > 0) byTask.set(task.id, pairs);
  }
  const paired = [...byTask.values()].flat();
  const passClusters = [...byTask.values()].map((pairs) =>
    pairs.map((pair) => Number(pair.passA) - Number(pair.passB)),
  );
  const seClusters = [...byTask.values()].map((pairs) => pairs.map((pair) => pair.seA - pair.seB));
  const icClusters = [...byTask.values()].map((pairs) => pairs.map((pair) => pair.icA - pair.icB));
  const attempt1 = bothPass + aOnly + bOnly + bothFail;
  const metricsA = modelMetrics(runsA, tasks, 1);
  const metricsB = modelMetrics(runsB, tasks, 1);
  return {
    armA: runsA[0]?.modelId ?? "",
    armB: runsB[0]?.modelId ?? "",
    discordant: { b: aOnly, c: bOnly },
    mcnemarP: mcnemarExactP(aOnly, bOnly),
    deltaTsr: attempt1 === 0 ? null : (aOnly - bOnly) / attempt1,
    newcombe95: newcombePaired95(bothPass, aOnly, bOnly, bothFail),
    deltaPassAt1: estimate(
      paired.map((pair) => Number(pair.passA) - Number(pair.passB)),
      passClusters,
      draws,
      seed,
    ),
    deltaCvr: rateDelta(metricsA.cvr, metricsB.cvr),
    deltaFar: rateDelta(metricsA.far, metricsB.far),
    deltaSe: estimate(
      paired.map((pair) => pair.seA - pair.seB),
      seClusters,
      draws,
      seed,
    ),
    deltaTe: {
      input: meanOrNull(paired.map((pair) => pair.inA - pair.inB)),
      output: meanOrNull(paired.map((pair) => pair.outA - pair.outB)),
    },
    deltaEl: meanOrNull(paired.map((pair) => pair.elA - pair.elB)),
    deltaIc: estimate(
      paired.map((pair) => pair.icA - pair.icB),
      icClusters,
      draws,
      seed,
    ),
    bootstrap: { draws, seed },
  };
}

function binomial(n: number, k: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(k) || k < 0 || n < 0 || k > n) return 0;
  let result = 1;
  for (let index = 1; index <= k; index += 1) {
    result = (result * (n - k + index)) / index;
  }
  return result;
}

function percentInterval(
  interval: readonly [number, number] | null,
): readonly [number, number] | null {
  if (interval === null) return null;
  return [round1(interval[0] * 100), round1(interval[1] * 100)];
}

/**
 * pass@1 and pass^k from per-task pass counts. pass@1 and pass^1 share one cluster
 * bootstrap. pass^k for k equal to the attempt count uses a Wilson interval. pass^3 uses
 * a cluster bootstrap. A k above the attempt count is null.
 */
export function reliabilityFromCounts(
  passCounts: readonly number[],
  attempts: number,
): {
  readonly passAt1: RateInterval;
  readonly passHat1: RateInterval;
  readonly passHat3: RateInterval | null;
  readonly passHat5: RateInterval | null;
  readonly consistencyGap: number | null;
} {
  const total = passCounts.length;
  const clusters = passCounts.map((count) =>
    Array.from({ length: Math.max(0, attempts) }, (_, index) => (index < count ? 1 : 0)),
  );
  const passAt1Rate =
    total === 0 || attempts <= 0
      ? null
      : round1((passCounts.reduce((sum, count) => sum + count / attempts, 0) / total) * 100);
  const passAt1: RateInterval = {
    rate: passAt1Rate,
    ci95: percentInterval(
      clusterInterval(clusters, ABLATION_BOOTSTRAP_DRAWS, ABLATION_BOOTSTRAP_SEED),
    ),
  };
  const hat = (k: number): RateInterval | null => {
    if (attempts < k || total === 0) return null;
    const denom = binomial(attempts, k);
    if (denom === 0) return null;
    const values = passCounts.map((count) => binomial(count, k) / denom);
    const rate = round1((values.reduce((sum, value) => sum + value, 0) / total) * 100);
    if (k === attempts) {
      const passed = passCounts.filter((count) => count === attempts).length;
      return { rate, ci95: wilson95(passed, total) };
    }
    return {
      rate,
      ci95: percentInterval(
        clusterInterval(
          values.map((value) => [value]),
          ABLATION_BOOTSTRAP_DRAWS,
          ABLATION_BOOTSTRAP_SEED,
        ),
      ),
    };
  };
  const passHat5 = hat(5);
  return {
    passAt1,
    passHat1: passAt1,
    passHat3: hat(3),
    passHat5,
    consistencyGap:
      passAt1.rate === null || passHat5 === null || passHat5.rate === null
        ? null
        : round1(passAt1.rate - passHat5.rate),
  };
}

function emptyCategories(): Record<FailureCategory, number> {
  return {
    size: 0,
    budget: 0,
    currency: 0,
    stock: 0,
    return_policy: 0,
    missing_metadata: 0,
    multi_item: 0,
    negative: 0,
    other: 0,
  };
}

function fieldCategories(field: string, negative: boolean, missing: boolean): FailureCategory[] {
  const names: FailureCategory[] = [];
  if (missing) names.push("missing_metadata");
  if (negative) names.push("negative");
  if (field === "options.Size") names.push("size");
  else if (field === "return_policy") names.push("return_policy");
  else if (field === "price" || field === "subtotal") names.push("budget");
  else if (field === "available" || field === "stock") names.push("stock");
  else if (!missing && !negative) names.push("other");
  return names;
}

function categoriesFor(
  task: Task,
  failures: readonly string[],
  cartLines: number,
): FailureCategory[] {
  const names = new Set<FailureCategory>();
  for (const failure of failures) {
    if (failure.includes("subtotal currency is not")) names.add("currency");
    if (failure.includes("fails subtotal")) names.add("budget");
    if (failure.includes(" lines, the task needs ")) {
      const wanted = task.predicate.kind === "cart" ? task.predicate.lines.length : 0;
      if (cartLines === 0 && wanted > 0) names.add("stock");
      else if (wanted > 1) names.add("multi_item");
      else names.add("other");
    }
    const missing = /^unmet missing (\S+)$/.exec(failure);
    const unmet = /^unmet (\S+) (eq|ne|lt|lte|gt|gte)$/.exec(failure);
    const missingField = missing?.[1];
    const unmetField = unmet?.[1];
    const unmetOp = unmet?.[2];
    if (missingField !== undefined) {
      for (const name of fieldCategories(missingField, false, true)) names.add(name);
    }
    if (unmetField !== undefined && unmetOp !== undefined) {
      for (const name of fieldCategories(unmetField, unmetOp === "ne", false)) names.add(name);
    }
  }
  if (names.size === 0) {
    const fallback: FailureCategory =
      task.group === 2
        ? "budget"
        : task.group === 3
          ? "size"
          : task.group === 4
            ? "stock"
            : task.group === 5
              ? "missing_metadata"
              : task.group === 6
                ? "multi_item"
                : task.group === 7
                  ? "negative"
                  : "other";
    names.add(fallback);
  }
  return [...names];
}

/** Counts attempt-1 failures by constraint kind. A task can add to more than one kind. */
export function failureCategoryCounts(
  tasks: readonly Task[],
  failed: readonly {
    readonly taskId: string;
    readonly failures: readonly string[];
    readonly cartLines: number;
  }[],
): Record<FailureCategory, number> {
  const counts = emptyCategories();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const row of failed) {
    const task = byId.get(row.taskId);
    if (task === undefined) continue;
    for (const name of categoriesFor(task, row.failures, row.cartLines)) counts[name] += 1;
  }
  return counts;
}

/** Builds the aggregate of a suite run. options.models gives each model's labels. */
export function buildAggregate(
  suite: SuiteResult,
  tasks: readonly Task[],
  options: {
    readonly label: string;
    readonly attempts: number;
    readonly generatedOn: string;
    readonly models?: readonly ModelConfig[];
    /** Repo path of the config file, stored on every run as repro.configPath. */
    readonly configPath: string;
    /** Repo path of a public per-task export. Null when the run has none. */
    readonly publicResultsPath?: string | null;
    /** Suite of the catalog that was scored. Default v0, which omits v1 metric fields. */
    readonly suiteVersion?: "v0" | "v1";
  },
): Aggregate {
  const suiteVersion = options.suiteVersion ?? "v0";
  const modelIds = [...new Set(suite.runs.map((run) => run.modelId))];
  const ablation = new Map<string, PairedAblation>();
  for (const model of options.models ?? []) {
    if (model.variant !== "prompt_only" || model.pair === undefined) continue;
    const comparison = pairedAblation(
      suite.runs.filter((run) => run.modelId === model.pair),
      suite.runs.filter((run) => run.modelId === model.id),
      tasks,
    );
    ablation.set(model.pair, comparison);
    ablation.set(model.id, comparison);
  }
  const runs: AggregateRun[] = modelIds.map((modelId) => {
    const own = suite.runs.filter((run) => run.modelId === modelId);
    const modelKind = own[0]?.modelKind ?? "scripted";
    const metrics = modelMetrics(own, tasks, options.attempts, suiteVersion);
    const config = options.models?.find((entry) => entry.id === modelId);
    const comparison = ablation.get(modelId);
    const scoredRun = (task: Task, attempt: number): RunRecord | undefined =>
      own.find(
        (run) => run.taskId === task.id && run.attempt === attempt && run.status === "scored",
      );
    const groups = (suiteVersion === "v1" ? GROUPS_V1 : GROUPS).map(({ group, name }) => {
      const inGroup = tasks.filter((task) => task.group === group);
      const passed = inGroup.filter((task) => scoredRun(task, 1)?.pass === true).length;
      return { group, name, inGroup, passed };
    });
    return {
      runId: `${options.label}/${modelId}`,
      modelId,
      ...modelLabels(config, modelId),
      kind: modelKind === "scripted" ? "reference" : "model",
      mode: "replay",
      generatedAt: options.generatedOn,
      tasksTotal: tasks.length,
      attempts: options.attempts,
      metrics: {
        tsr: {
          rate: metrics.tsr.percent,
          passed: metrics.tsr.k,
          total: metrics.tsr.n,
          ci95: metrics.tsr.ci95,
        },
        cmr: { rate: metrics.cmr.percent, matched: metrics.cmr.k, total: metrics.cmr.n },
        cvr: metrics.cvr.percent,
        far: metrics.far.percent,
        rc: metrics.rc?.percent ?? null,
        se: metrics.se.meanToolCalls,
        te: {
          prompt: metrics.te.meanInputTokens,
          completion: metrics.te.meanOutputTokens,
          // The scripted reference uses no tokens at all; provider thinking is not reported.
          thinking: modelKind === "scripted" ? 0 : null,
        },
        el: metrics.el.meanInferenceSeconds,
        ic: metrics.ic.meanUsdPerTask,
      },
      groups: groups.map(({ group, name, inGroup, passed }) => ({
        id: `group-${String(group)}`,
        name,
        passed,
        total: inGroup.length,
        rate: rate(passed, inGroup.length).percent,
      })),
      repro: {
        apiModelId: apiModelId(config),
        providerRoute: providerRoute(config),
        runDate: options.generatedOn,
        configPath: options.configPath,
        catalog: "synthetic",
        publicResultsPath: options.publicResultsPath ?? null,
      },
      detail: {
        modelKind,
        counts: {
          cvr: { k: metrics.cvr.k, n: metrics.cvr.n },
          far: { k: metrics.far.k, n: metrics.far.n },
          rc: metrics.rc === null ? null : { k: metrics.rc.k, n: metrics.rc.n },
        },
        icTotalUsd: metrics.ic.totalUsd,
        groupTasks: Object.fromEntries(
          groups.map(({ group, inGroup }) => [
            `group-${String(group)}`,
            inGroup.map((task) => task.id),
          ]),
        ),
        tasks: tasks.map((task) => {
          const first = scoredRun(task, 1);
          return {
            taskId: task.id,
            group: task.group,
            passByAttempt: Array.from(
              { length: options.attempts },
              (_, index) => scoredRun(task, index + 1)?.pass ?? null,
            ),
            cartBuilt: first?.cartBuilt ?? null,
            canonicalMatch: first?.canonicalMatch ?? null,
          };
        }),
        ...(comparison !== undefined ? { ablation: comparison } : {}),
        ...(suiteVersion === "v1"
          ? {
              reliability: {
                ...reliabilityFromCounts(
                  tasks.map((task) =>
                    Array.from({ length: options.attempts }, (_, index) =>
                      scoredRun(task, index + 1)?.pass === true ? 1 : 0,
                    ).reduce((sum: number, value) => sum + value, 0),
                  ),
                  options.attempts,
                ),
                cvrCi95: percentInterval(
                  clusterInterval(
                    tasks.flatMap((task) => {
                      if (task.predicate.kind !== "cart") return [];
                      const values: number[] = [];
                      for (let attempt = 1; attempt <= options.attempts; attempt += 1) {
                        const run = scoredRun(task, attempt);
                        if (run?.cartBuilt === true) values.push(run.pass ? 0 : 1);
                      }
                      if (values.length === 0) return [];
                      const rate = values.reduce((sum, value) => sum + value, 0) / values.length;
                      return [[rate]];
                    }),
                    ABLATION_BOOTSTRAP_DRAWS,
                    ABLATION_BOOTSTRAP_SEED,
                  ),
                ),
              },
              failureCategories: failureCategoryCounts(
                tasks,
                tasks.flatMap((task) => {
                  const first = scoredRun(task, 1);
                  if (first === undefined || first.pass) return [];
                  return [
                    {
                      taskId: task.id,
                      failures: first.failures,
                      cartLines: first.cart.length,
                    },
                  ];
                }),
              ),
            }
          : {}),
      },
    };
  });
  const reference = runs.every((run) => run.kind === "reference");
  return {
    schemaVersion: AGGREGATE_SCHEMA_VERSION,
    kind: reference ? "reference" : "model",
    label: options.label,
    note: reference
      ? "Reference run of the deterministic reference script over the offline replay harness. A suite integrity check, not a model result."
      : "Model results over the offline replay harness (Mode B). Latency is offline replay latency.",
    generatedOn: options.generatedOn,
    suite: {
      name: "Agent Shopping Index",
      version: suiteVersion,
      mode: "replay",
      tasks: tasks.length,
      attempts: options.attempts,
    },
    complete: suite.complete,
    ...(suite.incompleteReason !== undefined ? { incompleteReason: suite.incompleteReason } : {}),
    budget: {
      capUsd: suite.capUsd,
      spentUsd: Math.round(suite.spentUsd * 1_000_000) / 1_000_000,
    },
    runs,
  };
}

const reproSchema = z.strictObject({
  apiModelId: z.string().min(1).nullable(),
  providerRoute: z.string().min(1),
  runDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  configPath: z.string().min(1),
  catalog: z.literal("synthetic"),
  publicResultsPath: z.string().min(1).nullable(),
});

const storedAggregate = z
  .object({
    schemaVersion: z.union([z.literal(2), z.literal(3)]),
    runs: z
      .array(
        z
          .object({
            modelId: z.string().min(1),
            repro: reproSchema.optional(),
          })
          .passthrough(),
      )
      .min(1),
  })
  .passthrough();

/** A stored aggregate, version 2 (no repro) or version 3 (repro on every run). */
export interface StoredAggregate {
  readonly schemaVersion: 2 | 3;
  readonly runs: readonly {
    readonly modelId: string;
    readonly repro?: RunRepro;
  }[];
}

/**
 * Reads a version 2 or version 3 aggregate. Version 2 runs may omit repro. A version 3
 * run that omits repro is refused. Extra fields are kept out of the returned runs.
 */
export function readAggregate(raw: unknown): StoredAggregate {
  const parsed = storedAggregate.safeParse(raw);
  if (!parsed.success) {
    throw new IndexError("invalid_data", "The aggregate is not a version 2 or version 3 file.");
  }
  if (parsed.data.schemaVersion === 3 && parsed.data.runs.some((run) => run.repro === undefined)) {
    throw new IndexError("invalid_data", "A version 3 aggregate run is missing repro.");
  }
  return {
    schemaVersion: parsed.data.schemaVersion,
    runs: parsed.data.runs.map((run) => ({
      modelId: run.modelId,
      ...(run.repro !== undefined ? { repro: run.repro } : {}),
    })),
  };
}
