/**
 * Public copy of one raw run. index/results/raw is gitignored. `index:export` writes one
 * JSON line per task run under index/results/public/, with only the fields a reader needs
 * to check the aggregate, after scrubbing (scrub.ts).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { IndexError } from "./errors.js";
import { writeSafeText } from "./output.js";
import { scrubText } from "./scrub.js";

/** A run id safe to use as a file name. */
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

const publicRun = z.object({
  modelId: z.string().min(1),
  taskId: z.string().min(1),
  attempt: z.number().int().positive(),
  status: z.string().min(1),
  outcome: z.string().min(1),
  pass: z.boolean(),
  failures: z.array(z.string()),
  steps: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  tokens: z.object({
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
    thinking: z.null(),
  }),
  inferenceMs: z.number().nonnegative(),
  costUsd: z.number().nonnegative(),
});

/** One public task-run line. Unknown raw fields are dropped before this is built. */
export type PublicTaskRun = z.infer<typeof publicRun>;

const envelope = z.object({
  runId: z.string().regex(RUN_ID),
  runs: z.array(publicRun).min(1),
});

function fail(message: string): never {
  throw new IndexError("invalid_data", message);
}

/**
 * Builds the public JSONL text of a raw results file. Only the fields on PublicTaskRun
 * are kept. Every string is scrubbed with `secrets` (keys, buyer IP, environment values)
 * plus the fixed continue_url, handoff id and header rules.
 */
export function publicJsonl(
  raw: unknown,
  secrets: readonly string[],
): {
  readonly runId: string;
  readonly text: string;
  readonly runs: readonly PublicTaskRun[];
} {
  const parsed = envelope.safeParse(raw);
  if (!parsed.success) {
    fail("The raw results file does not have a runId and a runs array of task runs.");
  }
  const runs = parsed.data.runs.map((run) => {
    const serialized = JSON.stringify(run);
    if (serialized === undefined) fail(`Task ${run.taskId} could not be serialized.`);
    let cleaned: unknown;
    try {
      cleaned = JSON.parse(scrubText(serialized, secrets));
    } catch {
      fail(`Task ${run.taskId} is not valid JSON after scrubbing.`);
    }
    const again = publicRun.safeParse(cleaned);
    if (!again.success) fail(`Task ${run.taskId} is not valid after scrubbing.`);
    return again.data;
  });
  const text = `${runs.map((run) => JSON.stringify(run)).join("\n")}\n`;
  return { runId: parsed.data.runId, text, runs };
}

/**
 * Reads a raw results file and writes results/public/<runId>.jsonl. Returns the path.
 * Nothing is written when the text would still hold a continue_url (assertSafe).
 */
export function writePublicResults(
  resultsDir: string,
  rawPath: string,
  secrets: readonly string[],
): string {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(rawPath, "utf8"));
  } catch {
    fail(`${rawPath} is missing or is not JSON.`);
  }
  const published = publicJsonl(raw, secrets);
  const path = join(resultsDir, "public", `${published.runId}.jsonl`);
  writeSafeText(path, published.text);
  return path;
}
