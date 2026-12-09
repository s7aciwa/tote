// The CLI end to end on a copy of index/ data in a temp folder: run writes raw results and
// an aggregate, refuses provider models without --allow-spend or at cap 0, runs the
// OpenRouter config over a scripted fetch (no network), and rejects unknown commands.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { main } from "../src/cli.js";
import { loadRunConfig } from "../src/config.js";
import { INDEX_ROOT } from "../src/data.js";
import { scratchDir } from "./helpers.js";

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function sandbox(): string {
  const root = scratchDir("cli");
  made.push(root);
  for (const dir of ["catalog", "tasks", "reference", "config"]) {
    cpSync(join(INDEX_ROOT, dir), join(root, dir), { recursive: true });
  }
  return root;
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: { write: (text: string) => out.push(text) },
      stderr: { write: (text: string) => err.push(text) },
    },
    out,
    err,
  };
}

describe("index CLI", () => {
  it("run writes raw results and a reference aggregate and prints the summary", async () => {
    const root = sandbox();
    const streams = io();
    const code = await main(
      ["run", "--", "--config", join(root, "config", "reference.json"), "--trace"],
      streams.io,
      root,
    );
    expect(code).toBe(0);
    expect(streams.out.join("")).toContain("| reference-script | 25/25 100.0% |");
    const [runId] = readdirSync(join(root, "results", "raw"));
    expect(existsSync(join(root, "results", "raw", runId ?? "", "runs.json"))).toBe(true);
    const traceRun = readdirSync(join(root, "results", "traces")).find(
      (name) => !name.startsWith("."),
    );
    expect(existsSync(join(root, "results", "traces", traceRun ?? "", "index.json"))).toBe(true);
    const aggregate: unknown = JSON.parse(
      readFileSync(join(root, "results", "aggregates", "reference-v0.json"), "utf8"),
    );
    expect(aggregate).toMatchObject({ kind: "reference", complete: true, suite: { attempts: 3 } });
  });

  it("run refuses provider models without --allow-spend, and at cap 0, and writes nothing", async () => {
    const root = sandbox();
    const path = join(root, "config", "live.json");
    writeFileSync(
      path,
      JSON.stringify({
        label: "live",
        mode: "replay",
        models: [{ id: "gpt-6-luna", kind: "provider", provider: "openai", model: "gpt-6-luna" }],
      }),
    );
    const streams = io();
    expect(await main(["run", "--config", path], streams.io, root)).toBe(1);
    expect(streams.err.join("")).toContain("spend_not_allowed");
    expect(await main(["run", "--config", path, "--allow-spend"], streams.io, root)).toBe(1);
    expect(streams.err.join("")).toContain("budget_required");
    expect(existsSync(join(root, "results"))).toBe(false);
  });

  it("ships config/v0-openrouter.json: 3 OpenRouter models, 1 attempt, cap 5 USD, every model priced", () => {
    const run = loadRunConfig(join(INDEX_ROOT, "config", "v0-openrouter.json"));
    expect(run).toMatchObject({ label: "v0-openrouter", budgetUsd: 5, attempts: 1 });
    expect(run.models).toHaveLength(3);
    for (const model of run.models) {
      expect(model).toMatchObject({ kind: "provider", provider: "openrouter" });
      expect(run.prices[model.id]).toBeDefined();
    }
  });

  it("refuses the OpenRouter config with --allow-spend but no OPENROUTER_API_KEY", async () => {
    const root = sandbox();
    const streams = io();
    const config = join(root, "config", "v0-openrouter.json");
    const code = await main(["run", "--config", config, "--allow-spend"], streams.io, root, {
      env: {},
    });
    expect(code).toBe(1);
    expect(streams.err.join("")).toContain("OPENROUTER_API_KEY");
    expect(existsSync(join(root, "results", "aggregates"))).toBe(false);
  });

  it("runs the OpenRouter config over a scripted fetch with zdr and data_collection deny", async () => {
    const root = sandbox();
    const key = "sk-or-v1-test-index-not-a-real-key";
    const bodies: unknown[] = [];
    const fetch = (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      bodies.push(JSON.parse(String(init?.body)));
      const body = {
        id: "gen-1",
        object: "chat.completion",
        created: 1764600000,
        model: "test",
        choices: [
          { index: 0, finish_reason: "stop", message: { role: "assistant", content: "Done." } },
        ],
        usage: { prompt_tokens: 3000, completion_tokens: 100, total_tokens: 3100, cost: 0.0004 },
      };
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    const streams = io();
    const config = join(root, "config", "v0-openrouter.json");
    const code = await main(["run", "--config", config, "--allow-spend"], streams.io, root, {
      env: { OPENROUTER_API_KEY: key },
      fetch,
    });
    expect(streams.err.join("")).not.toContain("index:");
    expect(code).toBe(0);
    // 3 models x 25 tasks x 1 attempt, one step each.
    expect(bodies).toHaveLength(75);
    for (const body of bodies) {
      expect(body).toMatchObject({ provider: { zdr: true, data_collection: "deny" } });
    }
    const output = streams.out.join("") + streams.err.join("");
    expect(output).not.toContain(key);
    const aggregate: unknown = JSON.parse(
      readFileSync(join(root, "results", "aggregates", "v0-openrouter.json"), "utf8"),
    );
    expect(aggregate).toMatchObject({ kind: "model", complete: true, budget: { capUsd: 5 } });
    expect(JSON.stringify(aggregate)).not.toContain(key);
  });

  it("writes a budget-stopped run to results/partial/, never to results/aggregates/", async () => {
    const root = sandbox();
    const run = loadRunConfig(join(INDEX_ROOT, "config", "v0-openrouter.json"));
    const path = join(root, "config", "tiny.json");
    // Cap 0.3 USD: Gemini's reserve is more than 2 attempts x 65,536 x 2.50 / 1M = 0.328 USD.
    writeFileSync(
      path,
      JSON.stringify({ ...run, label: "tiny", budgetUsd: 0.3, models: run.models.slice(2) }),
    );
    const streams = io();
    const fetch = (): Promise<Response> => Promise.reject(new Error("no call expected"));
    const code = await main(["run", "--config", path, "--allow-spend"], streams.io, root, {
      env: { OPENROUTER_API_KEY: "sk-or-v1-test-index-not-a-real-key" },
      fetch,
    });
    expect(code).toBe(0);
    expect(existsSync(join(root, "results", "aggregates", "tiny.json"))).toBe(false);
    const partial: unknown = JSON.parse(
      readFileSync(join(root, "results", "partial", "tiny.json"), "utf8"),
    );
    expect(partial).toMatchObject({
      complete: false,
      incompleteReason: "budget",
      budget: { capUsd: 0.3, spentUsd: 0 },
    });
  });

  it("stops on a provider failure (404, wrong slug) and keeps the run out of results/aggregates/", async () => {
    const root = sandbox();
    let requests = 0;
    const fetch = (): Promise<Response> => {
      requests += 1;
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: 404, message: "No such model" } }), {
          status: 404,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    const streams = io();
    const config = join(root, "config", "v0-openrouter.json");
    const code = await main(["run", "--config", config, "--allow-spend"], streams.io, root, {
      env: { OPENROUTER_API_KEY: "sk-or-v1-test-index-not-a-real-key" },
      fetch,
    });
    expect(code).toBe(0);
    // One request: 404 is not retried, the run stops before the next task.
    expect(requests).toBe(1);
    expect(existsSync(join(root, "results", "aggregates"))).toBe(false);
    const partial: unknown = JSON.parse(
      readFileSync(join(root, "results", "partial", "v0-openrouter.json"), "utf8"),
    );
    expect(partial).toMatchObject({ complete: false, incompleteReason: "provider_failure" });
    const [runId] = readdirSync(join(root, "results", "raw"));
    const raw: unknown = JSON.parse(
      readFileSync(join(root, "results", "raw", runId ?? "", "runs.json"), "utf8"),
    );
    expect(raw).toMatchObject({
      runs: [{ status: "provider_failed", providerFailure: "invalid_request" }],
    });
  });

  it("export writes one public line and drops secrets, headers and continue_url", async () => {
    const root = sandbox();
    const secret = "sk-or-v1-export-sentinel";
    const rawDir = join(root, "incoming");
    mkdirSync(rawDir, { recursive: true });
    writeFileSync(
      join(rawDir, "runs.json"),
      JSON.stringify({
        runId: "export-test",
        complete: true,
        runs: [
          {
            modelId: "reference-script",
            taskId: "T01",
            attempt: 1,
            status: "scored",
            outcome: "handoff_ready",
            pass: true,
            failures: [`see continue_url ${secret}`],
            steps: 1,
            toolCalls: 1,
            tokens: { input: 1, output: 1, thinking: null },
            inferenceMs: 1,
            costUsd: 0,
            replay: { hits: 1 },
            headers: { Authorization: `Bearer ${secret}` },
            buyerIp: "8.8.4.4",
          },
        ],
      }),
    );
    const streams = io();
    const code = await main(["export", "--raw", join(rawDir, "runs.json")], streams.io, root, {
      env: { OPENROUTER_API_KEY: secret },
    });
    expect(code).toBe(0);
    const text = readFileSync(join(root, "results", "public", "export-test.jsonl"), "utf8");
    expect(text).not.toContain(secret);
    expect(text).not.toMatch(/continue_?url/i);
    expect(text).not.toContain("Authorization");
    expect(text).not.toContain("buyerIp");
    expect(text).not.toContain("replay");
    expect(text).toContain("handoff_ready");
    expect(streams.out.join("") + streams.err.join("")).not.toContain(secret);
  });

  it("rejects unknown commands and flags", async () => {
    const streams = io();
    expect(await main(["record"], streams.io)).toBe(2);
    expect(await main(["run", "--model", "x"], streams.io)).toBe(1);
    expect(streams.err.join("")).toContain("Usage");
  });
});
