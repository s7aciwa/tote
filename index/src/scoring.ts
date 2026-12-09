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

/** The six constraint groups (methodology section 6, task group breakdown table). */
export const GROUPS: readonly { readonly group: number; readonly name: string }[] = [
  { group: 1, name: "Exact Attributes" },
  { group: 2, name: "Budget & Subtotals" },
  { group: 3, name: "Variants & Stock" },
  { group: 4, name: "Multi-Item Kits" },
  { group: 5, name: "Negative Constraints" },
  { group: 6, name: "Impossible Tasks" },
];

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
    readonly version: "v0";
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

/** 95% Wilson score interval for k of n, in percent with one decimal; null when n is 0. */
export function wilson95(k: number, n: number): readonly [number, number] | null {
  if (n === 0) return null;
  const z = 1.959963984540054;
  const p = k / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denominator;
  return [round1(Math.max(0, center - half) * 100), round1(Math.min(1, center + half) * 100)];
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
  const impossible = tasks.filter((task) => !isSatisfiable(task));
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
  },
): Aggregate {
  const modelIds = [...new Set(suite.runs.map((run) => run.modelId))];
  const runs: AggregateRun[] = modelIds.map((modelId) => {
    const own = suite.runs.filter((run) => run.modelId === modelId);
    const modelKind = own[0]?.modelKind ?? "scripted";
    const metrics = modelMetrics(own, tasks, options.attempts);
    const config = options.models?.find((entry) => entry.id === modelId);
    const scoredRun = (task: Task, attempt: number): RunRecord | undefined =>
      own.find(
        (run) => run.taskId === task.id && run.attempt === attempt && run.status === "scored",
      );
    const groups = GROUPS.map(({ group, name }) => {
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
      version: "v0",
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
