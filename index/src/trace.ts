/**
 * Optional per-task traces (`--trace`). One JSON file per task run, plus index.json, under
 * index/results/traces/<runId>/. A trace records the task prompt, each tool call with the
 * arguments and the tool result as the model saw it, Tote's constraint checks, the final
 * cart lines, and the cost, tokens and time. Secrets are scrubbed (scrub.ts) and tool
 * results are clipped. The zod schemas are the contract for a later trace viewer.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ModelStepInput, OptedOutModelAdapter } from "@tote/agent";
import { z } from "zod";
import { IndexError } from "./errors.js";
import { assertSafe } from "./output.js";
import type { ScoredLine } from "./predicate.js";
import { scrubJson } from "./scrub.js";

/** Format version of one trace file and of index.json. */
export const TRACE_SCHEMA_VERSION = 1;

/**
 * Most characters kept of one tool result, and of one tool-call arguments value, after
 * scrubbing. Longer text is cut and marked clipped.
 */
export const TRACE_RESULT_CAP = 8192;

/** Most characters kept of the task prompt. */
export const TRACE_PROMPT_CAP = 32_768;

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

const traceCheck = z.strictObject({
  variantId: z.string().min(1).optional(),
  status: z.enum(["met", "unmet", "unknown", "deferred"]),
  constraint: z.unknown(),
  evidence: z.string(),
});

const traceStep = z.strictObject({
  /** Model step index, starting at 0. One step may contain several tool calls. */
  step: z.number().int().nonnegative(),
  name: z.string().min(1),
  /** Tool arguments as JSON. A string when the value was clipped. */
  arguments: z.unknown(),
  /** Tool result text as the model saw it, after scrubbing and clipping. */
  result: z.string(),
  clipped: z.boolean(),
});

/** Zod schema of one trace file. Exported for the trace viewer. */
export const TraceFileSchema = z.strictObject({
  schemaVersion: z.literal(TRACE_SCHEMA_VERSION),
  runId: z.string().regex(RUN_ID),
  modelId: z.string().min(1),
  taskId: z.string().min(1),
  attempt: z.number().int().positive(),
  prompt: z.string(),
  steps: z.array(traceStep),
  checks: z.array(traceCheck),
  cart: z.array(
    z.strictObject({
      variantId: z.string().min(1),
      quantity: z.number().int().positive(),
    }),
  ),
  costUsd: z.number().nonnegative(),
  tokens: z.strictObject({
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
    thinking: z.null(),
  }),
  inferenceMs: z.number().nonnegative(),
});

/** One trace file. */
export type TaskTrace = z.infer<typeof TraceFileSchema>;

/** Zod schema of index/results/traces/<runId>/index.json. Exported for the trace viewer. */
export const TraceIndexSchema = z.strictObject({
  schemaVersion: z.literal(TRACE_SCHEMA_VERSION),
  runId: z.string().regex(RUN_ID),
  catalog: z.literal("synthetic"),
  traces: z.array(
    z.strictObject({
      modelId: z.string().min(1),
      taskId: z.string().min(1),
      attempt: z.number().int().positive(),
      file: z.string().min(1),
    }),
  ),
});

/** The directory index of one traced run. */
export type TraceIndex = z.infer<typeof TraceIndexSchema>;

/** A tool call captured before scrubbing and clipping. */
export interface RawTraceCall {
  readonly step: number;
  readonly name: string;
  readonly arguments: unknown;
  readonly result: string;
}

/** A constraint check captured before scrubbing. */
export interface RawTraceCheck {
  readonly variantId?: string;
  readonly status: "met" | "unmet" | "unknown" | "deferred";
  readonly constraint: unknown;
  readonly evidence: string;
}

/** What the runner has at the end of one task run, before scrubbing. */
export interface RawTrace {
  readonly runId: string;
  readonly modelId: string;
  readonly taskId: string;
  readonly attempt: number;
  readonly prompt: string;
  readonly calls: readonly RawTraceCall[];
  readonly checks: readonly RawTraceCheck[];
  readonly cart: readonly ScoredLine[];
  readonly costUsd: number;
  readonly tokens: { readonly input: number; readonly output: number; readonly thinking: null };
  readonly inferenceMs: number;
}

/**
 * Records tool calls and the tool-result text the next model step receives, which is the
 * text the model saw. Call finish() after runAgent returns so a step that never got a
 * following turn is still recorded.
 */
export function createTraceCapture(): {
  wrap(inner: OptedOutModelAdapter): OptedOutModelAdapter;
  finish(): readonly RawTraceCall[];
} {
  const done: RawTraceCall[] = [];
  let pending: { step: number; name: string; arguments: unknown }[] = [];
  let seen = 0;
  let stepIndex = 0;
  return {
    wrap(inner) {
      const wrapped: OptedOutModelAdapter = {
        id: inner.id,
        trainingOptOut: inner.trainingOptOut,
        async step(input: ModelStepInput, signal: AbortSignal) {
          const contents: string[] = [];
          for (const message of input.messages) {
            if (message.role === "tool") contents.push(message.content);
          }
          const fresh = contents.slice(seen);
          seen = contents.length;
          for (let index = 0; index < pending.length; index += 1) {
            const call = pending[index];
            if (call === undefined) continue;
            done.push({ ...call, result: fresh[index] ?? "" });
          }
          pending = [];
          const output = await inner.step(input, signal);
          const step = stepIndex;
          stepIndex += 1;
          if (output.type === "tool_calls") {
            pending = output.calls.map((call) => ({
              step,
              name: call.name,
              arguments: call.input,
            }));
          }
          return output;
        },
      };
      return wrapped;
    },
    finish() {
      for (const call of pending) done.push({ ...call, result: "" });
      pending = [];
      return done;
    },
  };
}

function clip(text: string, cap: number): { readonly text: string; readonly clipped: boolean } {
  if (text.length <= cap) return { text, clipped: false };
  return { text: `${text.slice(0, cap)} [clipped]`, clipped: true };
}

function schemaError(kind: string, error: z.ZodError): IndexError {
  const issue = error.issues[0];
  const where = issue === undefined ? "" : ` at ${issue.path.join(".")}`;
  return new IndexError("invalid_data", `${kind} does not match its schema${where}.`);
}

/**
 * Scrubs a raw trace, clips tool results and arguments, and checks the result against
 * TraceFileSchema. The same secret list as the public export is applied.
 */
export function assembleTrace(raw: RawTrace, secrets: readonly string[]): TaskTrace {
  const draft = {
    schemaVersion: TRACE_SCHEMA_VERSION,
    runId: raw.runId,
    modelId: raw.modelId,
    taskId: raw.taskId,
    attempt: raw.attempt,
    prompt: raw.prompt,
    steps: raw.calls.map((call) => ({
      step: call.step,
      name: call.name,
      arguments: call.arguments,
      result: call.result,
      clipped: false,
    })),
    checks: raw.checks.map((check) => ({
      ...(check.variantId !== undefined ? { variantId: check.variantId } : {}),
      status: check.status,
      constraint: check.constraint,
      evidence: check.evidence,
    })),
    cart: raw.cart.map((line) => ({ variantId: line.variantId, quantity: line.quantity })),
    costUsd: raw.costUsd,
    tokens: raw.tokens,
    inferenceMs: raw.inferenceMs,
  };
  const scrubbed = TraceFileSchema.safeParse(scrubJson(draft, secrets));
  if (!scrubbed.success) throw schemaError(`Trace ${raw.taskId}`, scrubbed.error);
  const steps = scrubbed.data.steps.map((step) => {
    const result = clip(step.result, TRACE_RESULT_CAP);
    const argsText = JSON.stringify(step.arguments);
    const argsClipped = argsText !== undefined && argsText.length > TRACE_RESULT_CAP;
    return {
      ...step,
      arguments: argsClipped ? clip(argsText, TRACE_RESULT_CAP).text : step.arguments,
      result: result.text,
      clipped: result.clipped || argsClipped,
    };
  });
  const trace = {
    ...scrubbed.data,
    prompt: clip(scrubbed.data.prompt, TRACE_PROMPT_CAP).text,
    steps,
  };
  const checked = TraceFileSchema.safeParse(trace);
  if (!checked.success) throw schemaError(`Trace ${raw.taskId}`, checked.error);
  return checked.data;
}

/** File name of one trace: `<model>-<task>-<attempt>.json`, with unsafe characters replaced. */
export function traceFileName(modelId: string, taskId: string, attempt: number): string {
  const part = (value: string): string => {
    const cleaned = value.replace(/[^A-Za-z0-9._-]/g, "_");
    if (cleaned.length === 0) {
      throw new IndexError("invalid_data", "A trace file name is empty.");
    }
    return cleaned;
  };
  return `${part(modelId)}-${part(taskId)}-${String(attempt)}.json`;
}

function writeJson(path: string, value: unknown): void {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  assertSafe(text);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/**
 * Writes one JSON file per trace and index.json. Returns the directory. Refuses a run id
 * that is not a safe file name, and refuses text that still holds a continue_url.
 */
export function writeTraces(
  resultsDir: string,
  runId: string,
  traces: readonly TaskTrace[],
  secrets: readonly string[] = [],
): string {
  if (!RUN_ID.test(runId)) {
    throw new IndexError("invalid_data", `Run id ${runId} cannot be used as a directory name.`);
  }
  const dir = join(resultsDir, "traces", runId);
  const listed: { modelId: string; taskId: string; attempt: number; file: string }[] = [];
  for (const trace of traces) {
    const file = traceFileName(trace.modelId, trace.taskId, trace.attempt);
    // Scrub again at the boundary. assembleTrace already clipped, so this does not clip twice.
    const checked = TraceFileSchema.safeParse(scrubJson(trace, secrets));
    if (!checked.success) throw schemaError(`Trace ${trace.taskId}`, checked.error);
    writeJson(join(dir, file), checked.data);
    listed.push({
      modelId: checked.data.modelId,
      taskId: checked.data.taskId,
      attempt: checked.data.attempt,
      file,
    });
  }
  const index = TraceIndexSchema.safeParse({
    schemaVersion: TRACE_SCHEMA_VERSION,
    runId,
    catalog: "synthetic",
    traces: listed,
  });
  if (!index.success) throw schemaError("Trace index", index.error);
  writeJson(join(dir, "index.json"), index.data);
  return dir;
}
