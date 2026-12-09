import fs from "node:fs";
import path from "node:path";
import { getRepoRoot } from "./docs";
import { getSiteBase, withBase } from "./url";

/** Schema version matching `TRACE_SCHEMA_VERSION` in `@tote/index`. */
export const TRACE_SCHEMA_VERSION = 1 as const;

export type TraceCheckStatus = "met" | "unmet" | "unknown" | "deferred";

export interface TraceCheck {
  readonly variantId?: string;
  readonly status: TraceCheckStatus;
  readonly constraint: unknown;
  readonly evidence: string;
}

export interface TraceStep {
  readonly step: number;
  readonly name: string;
  readonly arguments: unknown;
  readonly result: string;
  readonly clipped: boolean;
}

export interface TraceCartLine {
  readonly variantId: string;
  readonly quantity: number;
}

/**
 * Validated trace file matching `TraceFileSchema` in `index/src/trace.ts`.
 */
export interface TaskTrace {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly modelId: string;
  readonly taskId: string;
  readonly attempt: number;
  readonly prompt: string;
  readonly steps: readonly TraceStep[];
  readonly checks: readonly TraceCheck[];
  readonly cart: readonly TraceCartLine[];
  readonly costUsd: number;
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly thinking: null;
  };
  readonly inferenceMs: number;
}

export interface TraceIndexEntry {
  readonly modelId: string;
  readonly taskId: string;
  readonly attempt: number;
  readonly file: string;
}

/**
 * Validated trace run index matching `TraceIndexSchema` in `index/src/trace.ts`.
 */
export interface TraceIndex {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly catalog: "synthetic";
  readonly traces: readonly TraceIndexEntry[];
}

export interface PublishedTrace {
  readonly slug: string;
  readonly href: string;
  readonly file: string;
  readonly catalog: "synthetic";
  readonly trace: TaskTrace;
}

export interface PublishedTraceRun {
  readonly runId: string;
  readonly catalog: "synthetic";
  readonly traces: readonly PublishedTrace[];
}

export interface PublishedTracesData {
  readonly sourcePath: string;
  readonly runs: readonly PublishedTraceRun[];
  readonly traces: readonly PublishedTrace[];
  readonly byModelId: ReadonlyMap<string, readonly PublishedTrace[]>;
}

type JsonObject = Readonly<Record<string, unknown>>;

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const SAFE_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;

/** Patterns that must never appear in a published trace file (defense in depth over the Index scrubber). */
const FORBIDDEN_TRACE_PATTERNS: readonly { readonly name: string; readonly re: RegExp }[] = [
  { name: "continue_url", re: /continue_url/i },
  { name: "example.invalid/continue", re: /example\.invalid\/continue/i },
  { name: "checkout key query parameter", re: /[?&]key=[A-Za-z0-9._-]{4,}/i },
  { name: "raw handoff token", re: /\bhandoff_[A-Za-z0-9_-]{16,}\b/ },
];

const TRACE_INDEX_KEYS = new Set(["schemaVersion", "runId", "catalog", "traces"]);
const TRACE_INDEX_ENTRY_KEYS = new Set(["modelId", "taskId", "attempt", "file"]);
const TRACE_FILE_KEYS = new Set([
  "schemaVersion",
  "runId",
  "modelId",
  "taskId",
  "attempt",
  "prompt",
  "steps",
  "checks",
  "cart",
  "costUsd",
  "tokens",
  "inferenceMs",
]);
const TRACE_STEP_KEYS = new Set(["step", "name", "arguments", "result", "clipped"]);
const TRACE_CHECK_KEYS = new Set(["variantId", "status", "constraint", "evidence"]);
const TRACE_CART_KEYS = new Set(["variantId", "quantity"]);
const TRACE_TOKENS_KEYS = new Set(["input", "output", "thinking"]);

function toObject(value: unknown): JsonObject | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return Object.fromEntries(Object.entries(value));
}

function hasOnlyAllowedKeys(obj: JsonObject, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return false;
    }
  }
  return true;
}

function readNonEmptyString(obj: JsonObject, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

function readString(obj: JsonObject, key: string): string | undefined {
  const val = obj[key];
  return typeof val === "string" ? val : undefined;
}

function readNonNegNumber(obj: JsonObject, key: string): number | undefined {
  const val = obj[key];
  return typeof val === "number" && Number.isFinite(val) && val >= 0 ? val : undefined;
}

function readNonNegInt(obj: JsonObject, key: string): number | undefined {
  const val = readNonNegNumber(obj, key);
  return val !== undefined && Number.isInteger(val) ? val : undefined;
}

function readPositiveInt(obj: JsonObject, key: string): number | undefined {
  const val = readNonNegInt(obj, key);
  return val !== undefined && val > 0 ? val : undefined;
}

function readCheckStatus(value: unknown): TraceCheckStatus | undefined {
  if (value === "met" || value === "unmet" || value === "unknown" || value === "deferred") {
    return value;
  }
  return undefined;
}

/**
 * Throws if raw trace JSON text contains forbidden secret or checkout-link patterns.
 */
export function assertTraceTextSafe(rawText: string, label: string): void {
  for (const rule of FORBIDDEN_TRACE_PATTERNS) {
    if (rule.re.test(rawText)) {
      throw new Error(`Trace file ${label} contains forbidden pattern (${rule.name}).`);
    }
  }
}

/**
 * Parses and validates one `index.json` matching `TraceIndexSchema` in `@tote/index`.
 */
export function parseTraceIndex(raw: unknown, label: string): TraceIndex {
  const obj = toObject(raw);
  if (!obj || !hasOnlyAllowedKeys(obj, TRACE_INDEX_KEYS)) {
    throw new Error(`${label}: invalid TraceIndex root object.`);
  }
  if (obj["schemaVersion"] !== TRACE_SCHEMA_VERSION) {
    throw new Error(`${label}: unsupported trace index schemaVersion.`);
  }
  const runId = readNonEmptyString(obj, "runId");
  if (runId === undefined || !RUN_ID_RE.test(runId)) {
    throw new Error(`${label}: invalid runId.`);
  }
  if (obj["catalog"] !== "synthetic") {
    throw new Error(`${label}: catalog must be "synthetic".`);
  }
  const rawTraces = obj["traces"];
  if (!Array.isArray(rawTraces)) {
    throw new Error(`${label}: traces must be an array.`);
  }

  const traces: TraceIndexEntry[] = [];
  for (let i = 0; i < rawTraces.length; i += 1) {
    const entry = toObject(rawTraces[i]);
    if (!entry || !hasOnlyAllowedKeys(entry, TRACE_INDEX_ENTRY_KEYS)) {
      throw new Error(`${label}.traces[${String(i)}]: invalid trace index entry.`);
    }
    const modelId = readNonEmptyString(entry, "modelId");
    const taskId = readNonEmptyString(entry, "taskId");
    const attempt = readPositiveInt(entry, "attempt");
    const file = readNonEmptyString(entry, "file");
    if (
      modelId === undefined ||
      taskId === undefined ||
      attempt === undefined ||
      file === undefined ||
      !SAFE_FILE_RE.test(file)
    ) {
      throw new Error(`${label}.traces[${String(i)}]: invalid modelId, taskId, attempt, or file.`);
    }
    traces.push({ modelId, taskId, attempt, file });
  }

  return {
    schemaVersion: TRACE_SCHEMA_VERSION,
    runId,
    catalog: "synthetic",
    traces,
  };
}

function parseTraceSteps(raw: unknown, label: string): readonly TraceStep[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${label}: steps must be an array.`);
  }
  const steps: TraceStep[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = toObject(raw[i]);
    if (!item || !hasOnlyAllowedKeys(item, TRACE_STEP_KEYS)) {
      throw new Error(`${label}.steps[${String(i)}]: invalid step object.`);
    }
    const step = readNonNegInt(item, "step");
    const name = readNonEmptyString(item, "name");
    const result = readString(item, "result");
    const clipped = item["clipped"];
    if (
      step === undefined ||
      name === undefined ||
      result === undefined ||
      typeof clipped !== "boolean" ||
      !("arguments" in item)
    ) {
      throw new Error(`${label}.steps[${String(i)}]: invalid step fields.`);
    }
    steps.push({
      step,
      name,
      arguments: item["arguments"],
      result,
      clipped,
    });
  }
  return steps;
}

function parseTraceChecks(raw: unknown, label: string): readonly TraceCheck[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${label}: checks must be an array.`);
  }
  const checks: TraceCheck[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = toObject(raw[i]);
    if (!item || !hasOnlyAllowedKeys(item, TRACE_CHECK_KEYS)) {
      throw new Error(`${label}.checks[${String(i)}]: invalid check object.`);
    }
    const status = readCheckStatus(item["status"]);
    const evidence = readString(item, "evidence");
    if (status === undefined || evidence === undefined || !("constraint" in item)) {
      throw new Error(`${label}.checks[${String(i)}]: invalid check fields.`);
    }
    if ("variantId" in item) {
      const variantId = readNonEmptyString(item, "variantId");
      if (variantId === undefined) {
        throw new Error(`${label}.checks[${String(i)}]: variantId must be a non-empty string.`);
      }
      checks.push({ variantId, status, constraint: item["constraint"], evidence });
    } else {
      checks.push({ status, constraint: item["constraint"], evidence });
    }
  }
  return checks;
}

function parseTraceCart(raw: unknown, label: string): readonly TraceCartLine[] {
  if (!Array.isArray(raw)) {
    throw new Error(`${label}: cart must be an array.`);
  }
  const lines: TraceCartLine[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = toObject(raw[i]);
    if (!item || !hasOnlyAllowedKeys(item, TRACE_CART_KEYS)) {
      throw new Error(`${label}.cart[${String(i)}]: invalid cart line.`);
    }
    const variantId = readNonEmptyString(item, "variantId");
    const quantity = readPositiveInt(item, "quantity");
    if (variantId === undefined || quantity === undefined) {
      throw new Error(`${label}.cart[${String(i)}]: invalid variantId or quantity.`);
    }
    lines.push({ variantId, quantity });
  }
  return lines;
}

/**
 * Parses and validates one trace JSON object matching `TraceFileSchema` in `@tote/index`.
 */
export function parseTraceFile(raw: unknown, label: string): TaskTrace {
  const obj = toObject(raw);
  if (!obj || !hasOnlyAllowedKeys(obj, TRACE_FILE_KEYS)) {
    throw new Error(`${label}: invalid TraceFile root object.`);
  }
  if (obj["schemaVersion"] !== TRACE_SCHEMA_VERSION) {
    throw new Error(`${label}: unsupported trace schemaVersion.`);
  }
  const runId = readNonEmptyString(obj, "runId");
  if (runId === undefined || !RUN_ID_RE.test(runId)) {
    throw new Error(`${label}: invalid runId.`);
  }
  const modelId = readNonEmptyString(obj, "modelId");
  const taskId = readNonEmptyString(obj, "taskId");
  const attempt = readPositiveInt(obj, "attempt");
  const prompt = readString(obj, "prompt");
  const costUsd = readNonNegNumber(obj, "costUsd");
  const inferenceMs = readNonNegNumber(obj, "inferenceMs");
  const tokensObj = toObject(obj["tokens"]);

  if (
    modelId === undefined ||
    taskId === undefined ||
    attempt === undefined ||
    prompt === undefined ||
    costUsd === undefined ||
    inferenceMs === undefined ||
    !tokensObj ||
    !hasOnlyAllowedKeys(tokensObj, TRACE_TOKENS_KEYS)
  ) {
    throw new Error(`${label}: missing or invalid required trace fields.`);
  }

  const inputTokens = readNonNegNumber(tokensObj, "input");
  const outputTokens = readNonNegNumber(tokensObj, "output");
  if (inputTokens === undefined || outputTokens === undefined || tokensObj["thinking"] !== null) {
    throw new Error(`${label}: invalid tokens object.`);
  }

  const steps = parseTraceSteps(obj["steps"], label);
  const checks = parseTraceChecks(obj["checks"], label);
  const cart = parseTraceCart(obj["cart"], label);

  return {
    schemaVersion: TRACE_SCHEMA_VERSION,
    runId,
    modelId,
    taskId,
    attempt,
    prompt,
    steps,
    checks,
    cart,
    costUsd,
    tokens: {
      input: inputTokens,
      output: outputTokens,
      thinking: null,
    },
    inferenceMs,
  };
}

/**
 * Converts a model id into a safe URL fragment identifier for `#model-<id>` links.
 */
export function slugifyModelId(modelId: string): string {
  const slug = modelId
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "model";
}

/**
 * Builds the URL slug under `/traces/` for one trace file.
 */
export function buildTraceSlug(runId: string, file: string): string {
  const stem = file.replace(/\.json$/i, "");
  return `${runId}/${stem}`;
}

function resolveTracesDir(repoRoot: string, overrideDir?: string): string {
  if (overrideDir !== undefined && overrideDir.trim().length > 0) {
    return path.resolve(overrideDir);
  }
  const envDir = process.env["TOTE_TRACES_DIR"]?.trim();
  if (envDir !== undefined && envDir.length > 0) {
    return path.resolve(envDir);
  }
  return path.join(repoRoot, "index", "results", "traces");
}

function compareTraces(a: PublishedTrace, b: PublishedTrace): number {
  const modelDiff = a.trace.modelId.localeCompare(b.trace.modelId);
  if (modelDiff !== 0) return modelDiff;
  const attemptDiff = a.trace.attempt - b.trace.attempt;
  if (attemptDiff !== 0) return attemptDiff;
  return a.trace.taskId.localeCompare(b.trace.taskId, undefined, { numeric: true });
}

/**
 * Loads and validates all published trace runs from `index/results/traces/` (or `TOTE_TRACES_DIR`).
 * Throws on invalid JSON, schema mismatch, missing files, or forbidden secret patterns.
 */
export function loadTraces(options?: {
  readonly repoRoot?: string;
  readonly tracesDir?: string;
  readonly base?: string;
}): PublishedTracesData {
  const repoRoot = options?.repoRoot ?? getRepoRoot();
  const base = options?.base ?? getSiteBase();
  const tracesDir = resolveTracesDir(repoRoot, options?.tracesDir);
  const sourcePath = "index/results/traces/";

  if (!fs.existsSync(tracesDir) || !fs.statSync(tracesDir).isDirectory()) {
    return {
      sourcePath,
      runs: [],
      traces: [],
      byModelId: new Map(),
    };
  }

  const runDirs = fs
    .readdirSync(tracesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));

  const runs: PublishedTraceRun[] = [];
  const allTraces: PublishedTrace[] = [];
  const byModelId = new Map<string, PublishedTrace[]>();

  for (const runDirName of runDirs) {
    if (!RUN_ID_RE.test(runDirName)) {
      throw new Error(`Invalid trace run directory name: ${runDirName}`);
    }
    const runDir = path.join(tracesDir, runDirName);
    const indexPath = path.join(runDir, "index.json");
    if (!fs.existsSync(indexPath)) {
      throw new Error(`Missing index.json in trace directory ${runDirName}.`);
    }

    const rawIndexText = fs.readFileSync(indexPath, "utf8");
    assertTraceTextSafe(rawIndexText, `${runDirName}/index.json`);
    const rawIndexJson: unknown = JSON.parse(rawIndexText);
    const traceIndex = parseTraceIndex(rawIndexJson, `${runDirName}/index.json`);
    if (traceIndex.runId !== runDirName) {
      throw new Error(
        `${runDirName}/index.json: runId "${traceIndex.runId}" does not match directory name.`,
      );
    }

    const runTraces: PublishedTrace[] = [];
    for (const entry of traceIndex.traces) {
      const filePath = path.join(runDir, entry.file);
      if (!fs.existsSync(filePath)) {
        throw new Error(`Missing trace file referenced in index.json: ${runDirName}/${entry.file}`);
      }
      const rawText = fs.readFileSync(filePath, "utf8");
      assertTraceTextSafe(rawText, `${runDirName}/${entry.file}`);
      const rawJson: unknown = JSON.parse(rawText);
      const trace = parseTraceFile(rawJson, `${runDirName}/${entry.file}`);

      if (
        trace.runId !== traceIndex.runId ||
        trace.modelId !== entry.modelId ||
        trace.taskId !== entry.taskId ||
        trace.attempt !== entry.attempt
      ) {
        throw new Error(
          `${runDirName}/${entry.file}: metadata does not match index.json entry (${entry.modelId}, ${entry.taskId}, attempt ${String(entry.attempt)}).`,
        );
      }

      const slug = buildTraceSlug(trace.runId, entry.file);
      const published: PublishedTrace = {
        slug,
        href: withBase(`/traces/${slug}/`, base),
        file: entry.file,
        catalog: traceIndex.catalog,
        trace,
      };
      runTraces.push(published);
    }

    runTraces.sort(compareTraces);
    runs.push({
      runId: traceIndex.runId,
      catalog: traceIndex.catalog,
      traces: runTraces,
    });
    for (const item of runTraces) {
      allTraces.push(item);
      const existing = byModelId.get(item.trace.modelId);
      if (existing) {
        existing.push(item);
      } else {
        byModelId.set(item.trace.modelId, [item]);
      }
    }
  }

  return {
    sourcePath,
    runs,
    traces: allTraces,
    byModelId,
  };
}

/**
 * Formats tool arguments as indented JSON, or returns clipped string text verbatim.
 */
export function formatPrettyJson(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  const formatted = JSON.stringify(value, null, 2);
  return formatted ?? "null";
}

/**
 * Pretty-prints a tool result string when it is valid JSON, or returns the raw string
 * (for example when the result was clipped at TRACE_RESULT_CAP).
 */
export function formatToolResult(result: string): string {
  const trimmed = result.trim();
  if (trimmed.length === 0) {
    return "(empty result)";
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return result;
    }
  }
  return result;
}

/**
 * Formats a structured Tote constraint object into a readable single-line label.
 */
export function formatConstraintLabel(constraint: unknown): string {
  const obj = toObject(constraint);
  if (!obj) {
    return typeof constraint === "string" ? constraint : (JSON.stringify(constraint) ?? "");
  }
  const kind = readString(obj, "kind");
  if (kind === "variant_option") {
    const name = readString(obj, "name") ?? "option";
    const value = readString(obj, "value") ?? "";
    const system = readString(obj, "system");
    return system !== undefined && system.length > 0
      ? `${name} = ${value} (${system})`
      : `${name} = ${value}`;
  }
  if (kind === "max_price") {
    const maxObj = toObject(obj["max"]);
    const amount = maxObj ? readString(maxObj, "amount") : readString(obj, "amount");
    const currency = maxObj ? readString(maxObj, "currency") : readString(obj, "currency");
    if (amount !== undefined && currency !== undefined) {
      return `price <= ${amount} ${currency}`;
    }
  }
  if (kind === "ships_to") {
    const country = readString(obj, "country");
    if (country !== undefined) {
      return `ships to ${country}`;
    }
  }
  return JSON.stringify(constraint) ?? "";
}

/**
 * Formats model inference time in milliseconds or seconds.
 */
export function formatDurationMs(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)} s`;
  }
  if (ms === 0) {
    return "0 ms";
  }
  if (ms < 1) {
    return `${ms.toFixed(2)} ms`;
  }
  return `${ms.toFixed(1)} ms`;
}

/**
 * Formats per-task USD cost cleanly.
 */
export function formatTraceCost(costUsd: number): string {
  if (costUsd === 0) {
    return "$0.00";
  }
  return `$${costUsd.toFixed(4)}`;
}

/**
 * Counts constraint check statuses for summary badges.
 */
export function countCheckStatuses(
  checks: readonly TraceCheck[],
): Readonly<Record<TraceCheckStatus, number>> {
  const counts: Record<TraceCheckStatus, number> = {
    met: 0,
    unmet: 0,
    unknown: 0,
    deferred: 0,
  };
  for (const check of checks) {
    counts[check.status] += 1;
  }
  return counts;
}
