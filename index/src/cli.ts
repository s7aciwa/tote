/**
 * Command line of the Index: `run` (pnpm index:run). Store traffic is always offline: the
 * replay backend answers from the synthetic catalog. A model provider is called only for a
 * config with provider models, a budget above 0 USD and --allow-spend.
 */
import { join, relative, resolve, sep } from "node:path";
import type { FetchFunction } from "@tote/agent";
import { createCatalog } from "./catalog.js";
import { loadRunConfig } from "./config.js";
import { INDEX_ROOT, loadCatalogFile, loadPlan, loadTasks } from "./data.js";
import { IndexError } from "./errors.js";
import { summaryTable, writeAggregate, writeRawResults } from "./output.js";
import { writePublicResults } from "./publish.js";
import { defaultAdapterFactory, runSuite } from "./runner.js";
import { buildAggregate } from "./scoring.js";
import { secretsFromEnv } from "./scrub.js";
import { writeTraces } from "./trace.js";

/** Output streams of the CLI. */
export interface CliIo {
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
}

/** Environment of a run: variables (OPENROUTER_API_KEY) and a test seam for HTTP. */
export interface CliEnv {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch?: FetchFunction;
}

/** Default run config: the reference script, budget cap 0. */
export const DEFAULT_CONFIG = join(INDEX_ROOT, "config", "reference.json");

const USAGE = [
  "Usage:",
  "  pnpm index:run [--config <file>] [--allow-spend] [--trace]",
  "      run the suite over the offline replay backend and write results. Provider models need",
  "      --allow-spend, a budgetUsd above 0 and OPENROUTER_API_KEY in .env.",
  "      --trace writes one scrubbed JSON file per task run under results/traces/<run id>/.",
  "  pnpm index:export --raw <results/raw/<run id>/runs.json>",
  "      write results/public/<run id>.jsonl, one safe line per task run.",
  "",
].join("\n");

/** Repo path of a config file that lives under the index directory. */
function configRepoPath(root: string, configFile: string): string {
  const rel = relative(root, resolve(configFile)).split(sep).join("/");
  if (rel.startsWith("..") || rel.startsWith("/")) {
    throw new IndexError("invalid_config", `Config ${configFile} is outside the index directory.`);
  }
  return `index/${rel}`;
}

/** Reads "--name value" pairs and value-less switches. Unknown flags are an error. */
function flags(
  args: readonly string[],
  valued: readonly string[],
  switches: readonly string[],
): Map<string, string> {
  const out = new Map<string, string>();
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index] ?? "";
    if (switches.includes(name)) {
      out.set(name, "true");
      continue;
    }
    const value = args[index + 1];
    if (!valued.includes(name) || value === undefined) {
      throw new IndexError("invalid_config", `Unknown or incomplete flag ${name}.\n${USAGE}`);
    }
    out.set(name, value);
    index += 1;
  }
  return out;
}

async function run(args: readonly string[], io: CliIo, root: string, env: CliEnv): Promise<void> {
  const options = flags(args, ["--config"], ["--allow-spend", "--trace"]);
  const configFile = options.get("--config") ?? DEFAULT_CONFIG;
  const config = loadRunConfig(configFile);
  const paid = config.models.some((model) => model.kind === "provider");
  const allowSpend = options.has("--allow-spend");
  if (paid && !allowSpend) {
    throw new IndexError(
      "spend_not_allowed",
      `Config ${config.label} names provider models, which cost money. Pass --allow-spend to run it.`,
    );
  }
  const catalog = createCatalog(loadCatalogFile(root, config.suite));
  const tasks = loadTasks(root, config.suite);
  const now = new Date();
  const runId = now.toISOString().replace(/[:.]/g, "-");
  const secrets = secretsFromEnv(env.env);
  const tracing = options.has("--trace");
  const suite = await runSuite({
    config,
    catalog,
    tasks,
    createAdapter: defaultAdapterFactory(
      loadPlan(root, config.suite),
      paid && allowSpend ? { env: env.env, ...(env.fetch ? { fetch: env.fetch } : {}) } : undefined,
      config.prices,
    ),
    ...(tracing ? { trace: { runId, secrets } } : {}),
    onRun: (record) =>
      io.stderr.write(
        `${record.modelId} ${record.taskId} attempt ${String(record.attempt)}: ${record.pass ? "pass" : "fail"}\n`,
      ),
  });
  const results = join(root, "results");
  const aggregate = buildAggregate(suite, tasks, {
    label: config.label,
    attempts: config.attempts,
    generatedOn: now.toISOString().slice(0, 10),
    models: config.models,
    configPath: configRepoPath(root, configFile),
    suiteVersion: config.suite,
  });
  const raw = writeRawResults(results, runId, suite);
  const written = writeAggregate(results, aggregate);
  io.stdout.write(summaryTable(aggregate));
  io.stdout.write(`\nRaw results: ${raw}\nAggregate: ${written}\n`);
  if (tracing) {
    const traceDir = writeTraces(results, runId, suite.traces, secrets);
    io.stdout.write(`Traces: ${traceDir}\n`);
  }
}

async function exportRun(
  args: readonly string[],
  io: CliIo,
  root: string,
  env: CliEnv,
): Promise<void> {
  const options = flags(args, ["--raw"], []);
  const rawPath = options.get("--raw");
  if (rawPath === undefined) {
    throw new IndexError("invalid_config", `Missing --raw.\n${USAGE}`);
  }
  const written = writePublicResults(join(root, "results"), rawPath, secretsFromEnv(env.env));
  io.stdout.write(`Public results: ${written}\n`);
}

/** Runs one command. Returns the exit code; IndexError messages go to stderr. */
export async function main(
  argv: readonly string[],
  io: CliIo,
  root: string = INDEX_ROOT,
  env: CliEnv = { env: {} },
): Promise<number> {
  // pnpm forwards a "--" separator ("pnpm index:run -- --config x"); it carries no meaning.
  const [command, ...rest] = argv.filter((arg, index) => !(arg === "--" && index <= 1));
  try {
    if (command === "run") await run(rest, io, root, env);
    else if (command === "export") await exportRun(rest, io, root, env);
    else {
      io.stderr.write(USAGE);
      return 2;
    }
    return 0;
  } catch (error) {
    if (error instanceof IndexError) {
      io.stderr.write(`index: ${error.code}: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}
