/**
 * Writing results: raw run records under results/raw/ (gitignored) and the aggregate under
 * results/aggregates/. Every write goes through assertSafe, which refuses text holding a
 * continue_url, so a buyer secret can never land in results (AGENTS.md product safety).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { IndexError } from "./errors.js";
import type { SuiteResult } from "./runner.js";
import type { Aggregate, PairedAblation } from "./scoring.js";
import { holdsContinueUrl, WITHHELD_QUERY } from "./wire.js";

/**
 * Throws IndexError "unsafe_output" when text holds a continue_url or the field name. The
 * fixed WITHHELD_QUERY placeholder is the one exemption: it is removed before the check.
 */
export function assertSafe(text: string): void {
  if (holdsContinueUrl(text.split(WITHHELD_QUERY).join(""))) {
    throw new IndexError("unsafe_output", "Output holds a continue_url; nothing was written.");
  }
}

/** Writes text after assertSafe. Adds a trailing newline when the text has none. */
export function writeSafeText(path: string, text: string): void {
  const body = text.endsWith("\n") ? text : `${text}\n`;
  assertSafe(body);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
}

function writeJson(path: string, value: unknown): void {
  writeSafeText(path, JSON.stringify(value, null, 2));
}

/** Writes results/raw/<runId>/runs.json. Returns the path. */
export function writeRawResults(resultsDir: string, runId: string, suite: SuiteResult): string {
  const path = join(resultsDir, "raw", runId, "runs.json");
  writeJson(path, { runId, complete: suite.complete, runs: suite.runs });
  return path;
}

/**
 * Writes the aggregate and returns the path. A complete v0 run goes to
 * results/aggregates/<label>.json, which the site publishes. A complete v1 run goes to
 * results/studies/<label>.json so the published v0 leaderboard stays unchanged. A run the
 * budget cap stopped goes to results/partial/<label>.json (gitignored).
 */
export function writeAggregate(resultsDir: string, aggregate: Aggregate): string {
  const folder = !aggregate.complete
    ? "partial"
    : aggregate.suite.version === "v1"
      ? "studies"
      : "aggregates";
  const path = join(resultsDir, folder, `${aggregate.label}.json`);
  writeJson(path, aggregate);
  return path;
}

function percent(value: number | null): string {
  return value === null ? "N/A" : `${value.toFixed(1)}%`;
}

function count(k: number, n: number, value: number | null): string {
  return `${String(k)}/${String(n)} ${percent(value)}`;
}

function num(value: number | null): string {
  return value === null ? "N/A" : String(value);
}

/** A plain-text summary: one metrics table, one group table and failing tasks per model. */
export function summaryTable(aggregate: Aggregate): string {
  const lines: string[] = [
    `${aggregate.label} (${aggregate.kind}, ${aggregate.suite.mode}, complete: ${String(aggregate.complete)})`,
    "",
    "| Model | TSR | 95% CI | CMR | CVR | FAR | RC | SE | TE in/out | EL s | IC USD/task |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const run of aggregate.runs) {
    const m = run.metrics;
    const c = run.detail.counts;
    const ci =
      m.tsr.ci95 === null ? "N/A" : `${m.tsr.ci95[0].toFixed(1)}-${m.tsr.ci95[1].toFixed(1)}%`;
    lines.push(
      `| ${run.modelId} | ${count(m.tsr.passed, m.tsr.total, m.tsr.rate)} | ${ci} | ` +
        `${count(m.cmr.matched, m.cmr.total, m.cmr.rate)} | ${count(c.cvr.k, c.cvr.n, m.cvr)} | ` +
        `${count(c.far.k, c.far.n, m.far)} | ` +
        `${c.rc === null ? "N/A" : count(c.rc.k, c.rc.n, m.rc)} | ` +
        `${num(m.se)} | ${num(m.te.prompt)}/${num(m.te.completion)} | ` +
        `${num(m.el)} | ${(m.ic ?? 0).toFixed(4)} |`,
    );
  }
  for (const run of aggregate.runs) {
    lines.push("", `Groups, ${run.modelId}:`, "", "| Group | Tasks | Passed |", "|---|---|---|");
    for (const group of run.groups) {
      const ids = run.detail.groupTasks[group.id] ?? [];
      const span = `${ids[0] ?? ""}-${ids[ids.length - 1] ?? ""}`;
      lines.push(
        `| ${group.id.replace("group-", "")} ${group.name} | ${span} | ${String(group.passed)}/${String(group.total)} |`,
      );
    }
    const failing = run.detail.tasks.filter((task) => task.passByAttempt[0] !== true);
    lines.push(
      "",
      `Failing on attempt 1: ${failing.map((task) => task.taskId).join(", ") || "none"}`,
    );
    const reliability = run.detail.reliability;
    if (reliability !== undefined) {
      lines.push(
        `pass@1 ${percent(reliability.passAt1.rate)} | pass^1 ${percent(reliability.passHat1.rate)} | ` +
          `pass^3 ${percent(reliability.passHat3?.rate ?? null)} | pass^5 ${percent(reliability.passHat5?.rate ?? null)} | ` +
          `gap ${reliability.consistencyGap === null ? "N/A" : `${reliability.consistencyGap.toFixed(1)} pp`}`,
      );
      const categories = run.detail.failureCategories;
      if (categories !== undefined) {
        const listed = Object.entries(categories)
          .map(([name, count]) => `${name} ${String(count)}`)
          .join(", ");
        lines.push(`Failure categories, attempt 1: ${listed}`);
      }
    }
  }
  const ablation = ablationTable(aggregate);
  if (ablation !== "") lines.push("", ablation.trimEnd());
  return `${lines.join("\n")}\n`;
}

function points(value: number | null): string {
  return value === null ? "N/A" : `${(value * 100).toFixed(1)} pp`;
}

function interval(low: number, high: number): string {
  return `[${(low * 100).toFixed(1)}, ${(high * 100).toFixed(1)}]`;
}

function fixed(value: number | null, digits: number): string {
  return value === null ? "N/A" : value.toFixed(digits);
}

function boot(estimate: PairedAblation["deltaSe"], digits: number): string {
  if (estimate.delta === null) return "N/A";
  const point = estimate.delta.toFixed(digits);
  if (estimate.ci95 === null) return point;
  return `${point} [${estimate.ci95[0].toFixed(digits)}, ${estimate.ci95[1].toFixed(digits)}]`;
}

/** One row per paired tote and prompt-only arm. Empty when the run has no pair. */
function ablationTable(aggregate: Aggregate): string {
  const seen = new Set<string>();
  const rows: PairedAblation[] = [];
  for (const run of aggregate.runs) {
    const ablation = run.detail.ablation;
    if (ablation === undefined) continue;
    const key = `${ablation.armA}\u0000${ablation.armB}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(ablation);
  }
  if (rows.length === 0) return "";
  const lines = [
    "Ablation, arm A (tote) minus arm B (prompt only):",
    "",
    "| Arm A | Arm B | b | c | delta TSR | McNemar p | Newcombe 95% | delta pass@1 | delta CVR | delta FAR | delta SE | delta TE | delta EL | delta IC |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const row of rows) {
    const pass =
      row.deltaPassAt1.delta === null
        ? "N/A"
        : row.deltaPassAt1.ci95 === null
          ? points(row.deltaPassAt1.delta)
          : `${points(row.deltaPassAt1.delta)} ${interval(row.deltaPassAt1.ci95[0], row.deltaPassAt1.ci95[1])}`;
    const wilson = row.newcombe95 === null ? "N/A" : interval(row.newcombe95[0], row.newcombe95[1]);
    lines.push(
      `| ${row.armA} | ${row.armB} | ${String(row.discordant.b)} | ${String(row.discordant.c)} | ` +
        `${points(row.deltaTsr)} | ${row.mcnemarP.toFixed(6)} | ${wilson} | ${pass} | ` +
        `${points(row.deltaCvr)} | ${points(row.deltaFar)} | ${boot(row.deltaSe, 2)} | ` +
        `${fixed(row.deltaTe.input, 0)}/${fixed(row.deltaTe.output, 0)} | ${fixed(row.deltaEl, 3)} | ` +
        `${boot(row.deltaIc, 6)} |`,
    );
  }
  return lines.join("\n");
}
