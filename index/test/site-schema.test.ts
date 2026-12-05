// The committed aggregates must load on the site. site/src/lib/leaderboard.ts (T-16) reads
// every JSON file in index/results/aggregates/ as { note?, runs: AggregateRun[] } and
// fails the site build on any run it cannot parse. This schema restates its required
// fields: non-empty strings, finite numbers, metrics nullable where the site accepts null
// (T-16c: shown as n/a), ci95 a pair or null, kind and mode from its lists. Extra fields (detail, suite, budget) are ignored by the site.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { INDEX_ROOT } from "../src/data.js";

const text = z.string().trim().min(1);
const num = z.number().finite();
const opt = num.nullable();

const SiteRun = z.object({
  runId: text,
  modelId: text,
  displayName: text.optional(),
  provider: text,
  effort: text,
  kind: z.enum(["sample", "reference", "model"]),
  mode: z.enum(["replay", "dev_store"]),
  generatedAt: text,
  tasksTotal: num,
  attempts: num,
  metrics: z.object({
    tsr: z.object({ rate: opt, passed: num, total: num, ci95: z.tuple([num, num]).nullable() }),
    cmr: z.object({ rate: opt, matched: num, total: num }),
    cvr: num.nullable(),
    far: opt,
    rc: opt,
    se: opt,
    te: z.object({ prompt: opt, completion: opt, thinking: opt }),
    el: opt,
    ic: opt,
  }),
  groups: z.array(z.object({ id: text, name: text, passed: num, total: num, rate: opt })),
});

const SitePayload = z.object({ note: text.optional(), runs: z.array(SiteRun).min(1) });

const dir = join(INDEX_ROOT, "results", "aggregates");

describe("committed aggregates match the site's AggregateRun schema", () => {
  const files = readdirSync(dir).filter((name) => name.endsWith(".json"));

  it("has at least the reference aggregate", () => {
    expect(files).toContain("reference-v0.json");
  });

  it.each(files)("%s", (name) => {
    const raw: unknown = JSON.parse(readFileSync(join(dir, name), "utf8"));
    const parsed = SitePayload.safeParse(raw);
    expect(parsed.error?.issues ?? []).toEqual([]);
    // No sample data in committed aggregates: only the reference script or real model runs.
    expect(parsed.data?.runs.every((run) => run.kind !== "sample")).toBe(true);
  });
});
