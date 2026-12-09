/**
 * Writing results: raw run records under results/raw/ (gitignored) and the aggregate under
 * results/aggregates/. Every write goes through assertSafe, which refuses text holding a
 * continue_url, so a buyer secret can never land in results (AGENTS.md product safety).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { IndexError } from "./errors.js";
import type { SuiteResult } from "./runner.js";
import type { Aggregate } from "./scoring.js";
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
 * Writes the aggregate and returns the path: results/aggregates/<label>.json for a
 * complete run, results/partial/<label>.json (gitignored) when the budget cap stopped it.
 * The site publishes every file in results/aggregates/, so a partial run never goes there
 * (T-14 review finding 3).
 */
export function writeAggregate(resultsDir: string, aggregate: Aggregate): string {
  const folder = aggregate.complete ? "aggregates" : "partial";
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
  }
  return `${lines.join("\n")}\n`;
}
