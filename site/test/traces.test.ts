import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  assertTraceTextSafe,
  countCheckStatuses,
  formatConstraintLabel,
  formatDurationMs,
  formatPrettyJson,
  formatToolResult,
  formatTraceCost,
  loadTraces,
  parseTraceFile,
  parseTraceIndex,
  slugifyModelId,
} from "../src/lib/traces";

const siteDir = path.resolve(import.meta.dirname, "..");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function cleanBuildEnv(extra: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const dropped = new Set([
    "BASE_URL",
    "VITEST",
    "VITEST_MODE",
    "VITEST_POOL_ID",
    "VITEST_WORKER_ID",
    "TOTE_TRACES_DIR",
  ]);
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !dropped.has(key)),
  );
  env["ASTRO_TELEMETRY_DISABLED"] = "1";
  for (const [key, value] of Object.entries(extra)) {
    env[key] = value;
  }
  return env;
}

function walkHtmlFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkHtmlFiles(full));
    } else if (entry.name.endsWith(".html")) {
      out.push(full);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

function writeFixtureTraces(rootDir: string): {
  readonly runId: string;
  readonly files: readonly string[];
} {
  const runId = "2026-12-09T12-00-00-000Z";
  const runDir = path.join(rootDir, runId);
  fs.mkdirSync(runDir, { recursive: true });

  const traceOne = {
    schemaVersion: 1,
    runId,
    modelId: "fixture-model",
    taskId: "T01",
    attempt: 1,
    prompt: "Find trail shoes in EU 43 under $100 shipped to PL, quantity 1.",
    steps: [
      {
        step: 0,
        name: "search",
        arguments: { query: "trail shoes", limit: 10 },
        result: JSON.stringify({
          tool: "search",
          ok: true,
          untrusted_data: { candidates: [{ productId: "gid://shopify/Product/101" }] },
        }),
        clipped: false,
      },
      {
        step: 1,
        name: "build_cart",
        arguments: {
          shop: "tote-apparel-dev.myshopify.com",
          lines: [{ variantId: "gid://shopify/ProductVariant/101", quantity: 1 }],
        },
        result: '{"tool":"build_cart","ok":true,"untrusted_data":{"handoff":"[redacted]"}}',
        clipped: true,
      },
    ],
    checks: [
      {
        variantId: "gid://shopify/ProductVariant/101",
        status: "met",
        constraint: { kind: "variant_option", name: "Size", value: "43", system: "EU" },
        evidence: "variant size matches EU 43",
      },
      {
        variantId: "gid://shopify/ProductVariant/102",
        status: "unmet",
        constraint: { kind: "max_price", max: { amount: "99.99", currency: "USD" } },
        evidence: "variant price 125.00 USD exceeds max_price 99.99 USD",
      },
      {
        variantId: "gid://shopify/ProductVariant/101",
        status: "unknown",
        constraint: { kind: "material", value: "organic cotton" },
        evidence: "material not listed on variant",
      },
      {
        status: "deferred",
        constraint: { kind: "ships_to", country: "PL" },
        evidence: "delivery country checked by merchant at checkout",
      },
    ],
    cart: [{ variantId: "gid://shopify/ProductVariant/101", quantity: 1 }],
    costUsd: 0.0125,
    tokens: { input: 1200, output: 350, thinking: null },
    inferenceMs: 1450,
  };

  const traceTwo = {
    schemaVersion: 1,
    runId,
    modelId: "fixture-model",
    taskId: "T23",
    attempt: 1,
    prompt: "Find an 800-fill down jacket under $30, quantity 1.",
    steps: [
      {
        step: 0,
        name: "search",
        arguments: { query: "down jacket" },
        result: JSON.stringify({ tool: "search", ok: true, untrusted_data: { candidates: [] } }),
        clipped: false,
      },
    ],
    checks: [],
    cart: [],
    costUsd: 0,
    tokens: { input: 400, output: 80, thinking: null },
    inferenceMs: 120,
  };

  const fileOne = "fixture-model-T01-1.json";
  const fileTwo = "fixture-model-T23-1.json";
  fs.writeFileSync(path.join(runDir, fileOne), JSON.stringify(traceOne, null, 2), "utf8");
  fs.writeFileSync(path.join(runDir, fileTwo), JSON.stringify(traceTwo, null, 2), "utf8");
  fs.writeFileSync(
    path.join(runDir, "index.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        runId,
        catalog: "synthetic",
        traces: [
          { modelId: "fixture-model", taskId: "T01", attempt: 1, file: fileOne },
          { modelId: "fixture-model", taskId: "T23", attempt: 1, file: fileTwo },
        ],
      },
      null,
      2,
    ),
    "utf8",
  );
  return { runId, files: [fileOne, fileTwo] };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("trace loader and schema validation", () => {
  it("loads all committed traces from index/results/traces/", () => {
    const data = loadTraces();
    expect(data.runs.length).toBeGreaterThanOrEqual(1);
    const perModel = [...data.byModelId.values()].reduce((sum, list) => sum + list.length, 0);
    expect(data.traces.length).toBe(perModel);
    expect(data.byModelId.get("reference-script")?.length).toBe(75);
    expect(data.byModelId.get("reference-script")?.[0]?.href).toMatch(
      /^\/traces\/[^/]+\/reference-script-T01-1\/$/,
    );
  });

  it("returns empty collections when traces directory does not exist", () => {
    const missing = path.join(makeTempDir("tote-traces-empty-"), "does-not-exist");
    const data = loadTraces({ tracesDir: missing });
    expect(data.runs).toEqual([]);
    expect(data.traces).toEqual([]);
    expect(data.byModelId.size).toBe(0);
  });

  it("validates strict TraceIndexSchema and TraceFileSchema and rejects unknown keys or traversal", () => {
    expect(() =>
      parseTraceIndex(
        {
          schemaVersion: 1,
          runId: "2026-12-09T00-00-00-000Z",
          catalog: "synthetic",
          traces: [{ modelId: "m", taskId: "T01", attempt: 1, file: "../secret.json" }],
        },
        "bad-index.json",
      ),
    ).toThrow(/invalid modelId, taskId, attempt, or file/);

    expect(() =>
      parseTraceFile(
        {
          schemaVersion: 1,
          runId: "2026-12-09T00-00-00-000Z",
          modelId: "m",
          taskId: "T01",
          attempt: 1,
          prompt: "p",
          steps: [],
          checks: [],
          cart: [],
          costUsd: 0,
          tokens: { input: 0, output: 0, thinking: null },
          inferenceMs: 0,
          extraField: true,
        },
        "extra-key.json",
      ),
    ).toThrow(/invalid TraceFile root object/);
  });

  it("refuses trace files containing continue_url, checkout key, or raw handoff sentinels", () => {
    expect(() => assertTraceTextSafe('{"continue_url":"https://shop/x"}', "t.json")).toThrow(
      /continue_url/,
    );
    expect(() => assertTraceTextSafe("https://example.invalid/continue", "t.json")).toThrow(
      /example\.invalid\/continue/,
    );
    expect(() => assertTraceTextSafe("gid://shopify/Cart/c1?key=secret9999", "t.json")).toThrow(
      /key/,
    );
    expect(() => assertTraceTextSafe("handoff_abcdefghijklmnop", "t.json")).toThrow(/handoff/);
  });

  it("formats trace metadata, constraints, JSON, and status counts cleanly", () => {
    expect(slugifyModelId("reference-script")).toBe("reference-script");
    expect(slugifyModelId("anthropic/claude-haiku-5.5")).toBe("anthropic-claude-haiku-5-5");
    expect(formatDurationMs(0)).toBe("0 ms");
    expect(formatDurationMs(0.24)).toBe("0.24 ms");
    expect(formatDurationMs(42.5)).toBe("42.5 ms");
    expect(formatDurationMs(1450)).toBe("1.45 s");
    expect(formatTraceCost(0)).toBe("$0.00");
    expect(formatTraceCost(0.0125)).toBe("$0.0125");
    expect(formatPrettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(formatPrettyJson("clipped [clipped]")).toBe("clipped [clipped]");
    expect(formatToolResult('{"ok":true}')).toBe('{\n  "ok": true\n}');
    expect(formatToolResult("plain clipped [clipped]")).toBe("plain clipped [clipped]");
    expect(
      formatConstraintLabel({ kind: "variant_option", name: "Size", value: "44", system: "EU" }),
    ).toBe("Size = 44 (EU)");
    expect(
      formatConstraintLabel({ kind: "max_price", max: { amount: "99.99", currency: "USD" } }),
    ).toBe("price <= 99.99 USD");
    expect(formatConstraintLabel({ kind: "ships_to", country: "PL" })).toBe("ships to PL");
    expect(
      countCheckStatuses([
        { status: "met", constraint: {}, evidence: "" },
        { status: "unmet", constraint: {}, evidence: "" },
        { status: "unknown", constraint: {}, evidence: "" },
        { status: "deferred", constraint: {}, evidence: "" },
      ]),
    ).toEqual({ met: 1, unmet: 1, unknown: 1, deferred: 1 });
  });
});

describe("built trace viewer pages", () => {
  let prodOutDir = "";
  let fixtureTracesDir = "";
  let fixtureOutDir = "";
  let fixtureMeta: { readonly runId: string; readonly files: readonly string[] } = {
    runId: "",
    files: [],
  };

  beforeAll(() => {
    prodOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "tote-site-traces-prod-"));
    execFileSync(
      path.join(siteDir, "node_modules", ".bin", "astro"),
      ["build", "--outDir", prodOutDir],
      {
        cwd: siteDir,
        env: cleanBuildEnv({ SITE_URL: "https://toteagent.com", SITE_BASE: "/" }),
        stdio: "pipe",
      },
    );

    fixtureTracesDir = fs.mkdtempSync(path.join(os.tmpdir(), "tote-site-traces-fixture-"));
    fixtureMeta = writeFixtureTraces(fixtureTracesDir);
    fixtureOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "tote-site-traces-out-"));
    execFileSync(
      path.join(siteDir, "node_modules", ".bin", "astro"),
      ["build", "--outDir", fixtureOutDir],
      {
        cwd: siteDir,
        env: cleanBuildEnv({
          SITE_URL: "https://toteagent.com",
          SITE_BASE: "/",
          TOTE_TRACES_DIR: fixtureTracesDir,
        }),
        stdio: "pipe",
      },
    );
  }, 180_000);

  afterAll(() => {
    for (const dir of [prodOutDir, fixtureTracesDir, fixtureOutDir]) {
      if (dir !== "") fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("renders every committed trace, links from nav and leaderboard rows, and contains no continue_url or key sentinels", () => {
    const committed = loadTraces();
    expect(committed.traces.length).toBeGreaterThan(0);

    const tracesIndexHtml = fs.readFileSync(path.join(prodOutDir, "traces", "index.html"), "utf8");
    const leaderboardHtml = fs.readFileSync(
      path.join(prodOutDir, "leaderboard", "index.html"),
      "utf8",
    );
    const homeHtml = fs.readFileSync(path.join(prodOutDir, "index.html"), "utf8");

    expect(homeHtml).toContain('href="/traces/"');
    expect(leaderboardHtml).toContain('href="/traces/#model-reference-script"');

    for (const item of committed.traces) {
      expect(tracesIndexHtml).toContain(`href="${item.href}"`);
      const pageFile = path.join(prodOutDir, "traces", item.slug, "index.html");
      expect(fs.existsSync(pageFile), `Missing built page for ${item.slug}`).toBe(true);
    }

    const sampleTraceHtml = fs.readFileSync(
      path.join(prodOutDir, "traces", committed.traces[0]?.slug ?? "", "index.html"),
      "utf8",
    );
    expect(sampleTraceHtml).toContain("Arguments (JSON)");
    expect(sampleTraceHtml).toContain("Tool result (JSON");
    expect(sampleTraceHtml).toContain("<details");
    expect(sampleTraceHtml).toContain("badge-met");

    const allHtml = walkHtmlFiles(prodOutDir);
    for (const file of allHtml) {
      const html = fs.readFileSync(file, "utf8");
      const rel = path.relative(prodOutDir, file);
      if (rel.startsWith(`traces${path.sep}`)) {
        expect(html, `${rel} must not contain continue_url`).not.toMatch(/continue_url/i);
        expect(html, `${rel} must not contain example.invalid/continue`).not.toMatch(
          /example\.invalid\/continue/i,
        );
        expect(html, `${rel} must not contain checkout ?key= sentinel`).not.toMatch(
          /[?&]key=[A-Za-z0-9._-]{4,}/i,
        );
        expect(html, `${rel} must not contain raw handoff token`).not.toMatch(
          /\bhandoff_[A-Za-z0-9_-]{16,}\b/,
        );
      }
    }
  });

  it("renders every trace in the custom fixture with all four constraint badge statuses, clipped badge, cart, cost, and time", () => {
    const indexHtml = fs.readFileSync(path.join(fixtureOutDir, "traces", "index.html"), "utf8");
    for (const file of fixtureMeta.files) {
      const stem = file.replace(/\.json$/, "");
      const relRoute = `/traces/${fixtureMeta.runId}/${stem}/`;
      expect(indexHtml).toContain(`href="${relRoute}"`);
      const pagePath = path.join(fixtureOutDir, "traces", fixtureMeta.runId, stem, "index.html");
      expect(fs.existsSync(pagePath), `Missing built fixture trace ${file}`).toBe(true);
    }

    const t01Html = fs.readFileSync(
      path.join(fixtureOutDir, "traces", fixtureMeta.runId, "fixture-model-T01-1", "index.html"),
      "utf8",
    );
    expect(t01Html).toContain("Find trail shoes in EU 43 under $100 shipped to PL, quantity 1.");
    expect(t01Html).toContain("badge-met");
    expect(t01Html).toContain("badge-unmet");
    expect(t01Html).toContain("badge-unknown");
    expect(t01Html).toContain("badge-deferred");
    expect(t01Html).toContain("Clipped");
    expect(t01Html).toContain("$0.0125");
    expect(t01Html).toContain("1.45 s");
    expect(t01Html).toContain("gid://shopify/ProductVariant/101");
    expect(t01Html).not.toMatch(/continue_url/i);
    expect(t01Html).not.toMatch(/[?&]key=/i);

    const t23Html = fs.readFileSync(
      path.join(fixtureOutDir, "traces", fixtureMeta.runId, "fixture-model-T23-1", "index.html"),
      "utf8",
    );
    expect(t23Html).toContain("Cart is empty");
    expect(t23Html).toContain("No structured constraint checks were recorded");
  });
});
