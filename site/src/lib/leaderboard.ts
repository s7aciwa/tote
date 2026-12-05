import fs from "node:fs";
import path from "node:path";
import { getRepoRoot } from "./docs";

/**
 * Per-group task pass breakdown defined in docs/index/methodology.md Section 6.
 */
export interface GroupBreakdown {
  readonly id: string;
  readonly name: string;
  readonly passed: number;
  readonly total: number;
  readonly rate: number | null;
}

/**
 * Nine evaluation metrics defined in docs/index/methodology.md Section 6.
 * Fields allowed to be null by index/src/scoring.ts render as "n/a".
 */
export interface AggregateMetrics {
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
  /** Null when zero carts were built on Tasks 01 to 22 (n/a per methodology). */
  readonly cvr: number | null;
  readonly far: number | null;
  /** Null when fewer than 3 attempts ran. */
  readonly rc: number | null;
  readonly se: number | null;
  readonly te: {
    readonly prompt: number | null;
    readonly completion: number | null;
    /** 0 for scripted reference runs, null for provider runs when not separately reported. */
    readonly thinking: number | null;
  };
  readonly el: number | null;
  readonly ic: number | null;
}

export type RunKind = "sample" | "reference" | "model";
export type RunMode = "replay" | "dev_store";

/**
 * Single aggregate run record consumed by the Leaderboard page.
 */
export interface AggregateRun {
  readonly runId: string;
  readonly modelId: string;
  readonly displayName: string;
  readonly provider: string;
  readonly effort: string;
  readonly kind: RunKind;
  readonly mode: RunMode;
  readonly generatedAt: string;
  readonly tasksTotal: number;
  readonly attempts: number;
  readonly metrics: AggregateMetrics;
  readonly groups: readonly GroupBreakdown[];
}

export interface LeaderboardData {
  readonly source: "aggregates" | "sample";
  readonly sourcePath: string;
  readonly isSample: boolean;
  readonly hasRealModelResults: boolean;
  readonly note: string;
  readonly runs: readonly AggregateRun[];
  readonly warnings: readonly string[];
}

type JsonObject = Readonly<Record<string, unknown>>;

function toObject(value: unknown): JsonObject | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return Object.fromEntries(Object.entries(value));
}

function readString(obj: JsonObject, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function readNumber(obj: JsonObject, key: string): number | undefined {
  const val = obj[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function readNullableNumber(obj: JsonObject, key: string): number | null | undefined {
  const val = obj[key];
  if (val === null) {
    return null;
  }
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function parseKind(value: unknown): RunKind | undefined {
  if (value === "sample" || value === "reference" || value === "model") {
    return value;
  }
  return undefined;
}

function parseMode(value: unknown): RunMode | undefined {
  if (value === "replay" || value === "dev_store") {
    return value;
  }
  return undefined;
}

function parseCi95(value: unknown): readonly [number, number] | null | undefined {
  if (value === null) {
    return null;
  }
  if (!Array.isArray(value) || value.length !== 2) {
    return undefined;
  }
  const low: unknown = value[0];
  const high: unknown = value[1];
  if (
    typeof low !== "number" ||
    typeof high !== "number" ||
    !Number.isFinite(low) ||
    !Number.isFinite(high)
  ) {
    return undefined;
  }
  return [low, high];
}

function parseGroups(value: unknown): readonly GroupBreakdown[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const groups: GroupBreakdown[] = [];
  for (const item of value) {
    const obj = toObject(item);
    if (!obj) {
      return undefined;
    }
    const id = readString(obj, "id");
    const name = readString(obj, "name");
    const passed = readNumber(obj, "passed");
    const total = readNumber(obj, "total");
    const rate = readNullableNumber(obj, "rate");
    if (
      id === undefined ||
      name === undefined ||
      passed === undefined ||
      total === undefined ||
      rate === undefined
    ) {
      return undefined;
    }
    groups.push({ id, name, passed, total, rate });
  }
  return groups;
}

function parseMetrics(value: unknown): AggregateMetrics | undefined {
  const obj = toObject(value);
  if (!obj) {
    return undefined;
  }

  const tsrObj = toObject(obj["tsr"]);
  const cmrObj = toObject(obj["cmr"]);
  const teObj = toObject(obj["te"]);
  if (!tsrObj || !cmrObj || !teObj) {
    return undefined;
  }

  const tsrRate = readNullableNumber(tsrObj, "rate");
  const tsrPassed = readNumber(tsrObj, "passed");
  const tsrTotal = readNumber(tsrObj, "total");
  const ci95 = parseCi95(tsrObj["ci95"]);

  const cmrRate = readNullableNumber(cmrObj, "rate");
  const cmrMatched = readNumber(cmrObj, "matched");
  const cmrTotal = readNumber(cmrObj, "total");

  const cvr = readNullableNumber(obj, "cvr");
  const far = readNullableNumber(obj, "far");
  const rc = readNullableNumber(obj, "rc");
  const se = readNullableNumber(obj, "se");

  const prompt = readNullableNumber(teObj, "prompt");
  const completion = readNullableNumber(teObj, "completion");
  const thinking = readNullableNumber(teObj, "thinking");

  const el = readNullableNumber(obj, "el");
  const ic = readNullableNumber(obj, "ic");

  if (
    tsrRate === undefined ||
    tsrPassed === undefined ||
    tsrTotal === undefined ||
    ci95 === undefined ||
    cmrRate === undefined ||
    cmrMatched === undefined ||
    cmrTotal === undefined ||
    cvr === undefined ||
    far === undefined ||
    rc === undefined ||
    se === undefined ||
    prompt === undefined ||
    completion === undefined ||
    thinking === undefined ||
    el === undefined ||
    ic === undefined
  ) {
    return undefined;
  }

  return {
    tsr: { rate: tsrRate, passed: tsrPassed, total: tsrTotal, ci95 },
    cmr: { rate: cmrRate, matched: cmrMatched, total: cmrTotal },
    cvr,
    far,
    rc,
    se,
    te: { prompt, completion, thinking },
    el,
    ic,
  };
}

function parseSingleRun(value: unknown): AggregateRun | undefined {
  const obj = toObject(value);
  if (!obj) {
    return undefined;
  }

  const runId = readString(obj, "runId");
  const modelId = readString(obj, "modelId");
  const displayName = readString(obj, "displayName") ?? modelId;
  const provider = readString(obj, "provider");
  const effort = readString(obj, "effort");
  const kind = parseKind(obj["kind"]);
  const mode = parseMode(obj["mode"]);
  const generatedAt = readString(obj, "generatedAt");
  const tasksTotal = readNumber(obj, "tasksTotal");
  const attempts = readNumber(obj, "attempts");
  const metrics = parseMetrics(obj["metrics"]);
  const groups = parseGroups(obj["groups"]);

  if (
    runId === undefined ||
    modelId === undefined ||
    displayName === undefined ||
    provider === undefined ||
    effort === undefined ||
    kind === undefined ||
    mode === undefined ||
    generatedAt === undefined ||
    tasksTotal === undefined ||
    attempts === undefined ||
    metrics === undefined ||
    groups === undefined
  ) {
    return undefined;
  }

  return {
    runId,
    modelId,
    displayName,
    provider,
    effort,
    kind,
    mode,
    generatedAt,
    tasksTotal,
    attempts,
    metrics,
    groups,
  };
}

/**
 * Parses an aggregate JSON payload (either a single run object, an array of runs,
 * or an envelope with `{ runs: [...], note?: string }`).
 */
export function parseAggregatePayload(
  raw: unknown,
  fileLabel: string,
): {
  readonly runs: readonly AggregateRun[];
  readonly note?: string;
  readonly warnings: readonly string[];
} {
  const warnings: string[] = [];
  const runs: AggregateRun[] = [];

  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i += 1) {
      const parsed = parseSingleRun(raw[i]);
      if (parsed) {
        runs.push(parsed);
      } else {
        warnings.push(`${fileLabel}[${String(i)}]: skipped invalid aggregate entry`);
      }
    }
    return { runs, warnings };
  }

  const obj = toObject(raw);
  if (!obj) {
    return { runs: [], warnings: [`${fileLabel}: root JSON value must be an object or array`] };
  }

  const note = readString(obj, "note");
  const nestedRuns = obj["runs"];

  if (Array.isArray(nestedRuns)) {
    for (let i = 0; i < nestedRuns.length; i += 1) {
      const parsed = parseSingleRun(nestedRuns[i]);
      if (parsed) {
        runs.push(parsed);
      } else {
        warnings.push(`${fileLabel}.runs[${String(i)}]: skipped invalid aggregate entry`);
      }
    }
    if (note !== undefined) {
      return { runs, note, warnings };
    }
    return { runs, warnings };
  }

  const single = parseSingleRun(obj);
  if (single) {
    runs.push(single);
  } else {
    warnings.push(`${fileLabel}: JSON object does not match the aggregate run schema`);
  }
  if (note !== undefined) {
    return { runs, note, warnings };
  }
  return { runs, warnings };
}

function kindOrder(kind: RunKind): number {
  switch (kind) {
    case "model":
      return 0;
    case "reference":
      return 1;
    case "sample":
      return 2;
  }
}

function sortRuns(runs: readonly AggregateRun[]): AggregateRun[] {
  return [...runs].sort((a, b) => {
    const kindDiff = kindOrder(a.kind) - kindOrder(b.kind);
    if (kindDiff !== 0) {
      return kindDiff;
    }
    const tsrDiff = (b.metrics.tsr.rate ?? -1) - (a.metrics.tsr.rate ?? -1);
    if (tsrDiff !== 0) {
      return tsrDiff;
    }
    const cmrDiff = (b.metrics.cmr.rate ?? -1) - (a.metrics.cmr.rate ?? -1);
    if (cmrDiff !== 0) {
      return cmrDiff;
    }
    return a.displayName.localeCompare(b.displayName);
  });
}

function loadJsonFile(filePath: string): unknown {
  const text = fs.readFileSync(filePath, "utf8");
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

/**
 * Resolves the default local sample aggregates file inside `site/src/data/`.
 */
export function getDefaultSampleFilePath(repoRoot: string = getRepoRoot()): string {
  return path.join(repoRoot, "site", "src", "data", "sample-aggregates.json");
}

/**
 * Loads leaderboard aggregates from `index/results/aggregates/` relative to `repoRoot`.
 * Falls back to `site/src/data/sample-aggregates.json` when no committed aggregates exist.
 */
export function loadLeaderboard(options?: {
  readonly repoRoot?: string;
  readonly sampleFilePath?: string;
}): LeaderboardData {
  const repoRoot = options?.repoRoot ?? getRepoRoot();
  const aggregatesDir = path.join(repoRoot, "index", "results", "aggregates");
  const sampleFilePath = options?.sampleFilePath ?? getDefaultSampleFilePath();

  if (fs.existsSync(aggregatesDir) && fs.statSync(aggregatesDir).isDirectory()) {
    const jsonFiles = fs
      .readdirSync(aggregatesDir)
      .filter((entry) => entry.endsWith(".json"))
      .sort((a, b) => a.localeCompare(b));

    if (jsonFiles.length > 0) {
      const runs: AggregateRun[] = [];
      const warnings: string[] = [];
      let note = "";

      for (const fileName of jsonFiles) {
        const fullPath = path.join(aggregatesDir, fileName);
        try {
          const payload = loadJsonFile(fullPath);
          const result = parseAggregatePayload(payload, fileName);
          runs.push(...result.runs);
          warnings.push(...result.warnings);
          if (note.length === 0 && result.note !== undefined) {
            note = result.note;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : "unknown JSON error";
          warnings.push(`${fileName}: failed to read JSON (${message})`);
        }
      }

      if (warnings.length > 0) {
        throw new Error(`Invalid aggregate JSON in ${aggregatesDir}:\n- ${warnings.join("\n- ")}`);
      }

      if (runs.length === 0) {
        throw new Error(
          `Found ${String(jsonFiles.length)} JSON file(s) in ${aggregatesDir} (${jsonFiles.join(", ")}), but none contained aggregate runs.`,
        );
      }

      const sorted = sortRuns(runs);
      const hasRealModelResults = sorted.some((run) => run.kind === "model");
      const isSample = sorted.every((run) => run.kind === "sample");
      return {
        source: "aggregates",
        sourcePath: "index/results/aggregates/",
        isSample,
        hasRealModelResults,
        note:
          note.length > 0
            ? note
            : hasRealModelResults
              ? "Loaded from committed aggregate JSON files in index/results/aggregates/."
              : "Committed reference run data from index/results/aggregates/ (no live model benchmark results yet).",
        runs: sorted,
        warnings,
      };
    }
  }

  const samplePayload = loadJsonFile(sampleFilePath);
  const parsedSample = parseAggregatePayload(samplePayload, "sample-aggregates.json");
  if (parsedSample.warnings.length > 0 || parsedSample.runs.length === 0) {
    throw new Error(
      `Invalid sample aggregate file ${sampleFilePath}: ${parsedSample.warnings.join("; ") || "no runs found"}`,
    );
  }
  const sortedSample = sortRuns(parsedSample.runs);

  return {
    source: "sample",
    sourcePath: "site/src/data/sample-aggregates.json",
    isSample: true,
    hasRealModelResults: false,
    note:
      parsedSample.note ??
      "Sample data, not results. No benchmark runs have been committed to index/results/aggregates/ yet.",
    runs: sortedSample,
    warnings: parsedSample.warnings,
  };
}

/**
 * Formats a percentage value with one decimal place, or returns "n/a" for null.
 */
export function formatPercent(value: number | null): string {
  if (value === null) {
    return "n/a";
  }
  return `${value.toFixed(1)}%`;
}

/**
 * Formats a 95% Wilson confidence interval pair, or returns "n/a" for null.
 */
export function formatCi95(ci95: readonly [number, number] | null): string {
  if (ci95 === null) {
    return "n/a";
  }
  return `${ci95[0].toFixed(1)}% to ${ci95[1].toFixed(1)}%`;
}

/**
 * Formats a step count with one decimal place, or returns "n/a" for null.
 */
export function formatSteps(value: number | null): string {
  if (value === null) {
    return "n/a";
  }
  return value.toFixed(1);
}

/**
 * Formats an inference latency in seconds with one decimal place, or returns "n/a" for null.
 */
export function formatSeconds(value: number | null): string {
  if (value === null) {
    return "n/a";
  }
  return `${value.toFixed(1)}s`;
}

/**
 * Formats a USD cost value with three decimal places, or returns "n/a" for null.
 */
export function formatUsd(value: number | null): string {
  if (value === null) {
    return "n/a";
  }
  return `$${value.toFixed(3)}`;
}
