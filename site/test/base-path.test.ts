import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RootContent } from "hast";
import rehypeParse from "rehype-parse";
import { unified } from "unified";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadDocPages } from "../src/lib/docs";
import { normalizeBase, withBase } from "../src/lib/url";

const BASE = "/tote/";
const siteDir = path.resolve(import.meta.dirname, "..");

function htmlFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...htmlFiles(full));
    } else if (entry.name.endsWith(".html")) {
      results.push(full);
    }
  }
  return results.sort((a, b) => a.localeCompare(b));
}

function isExternalOrNonPath(value: string): boolean {
  return (
    value.startsWith("https://") ||
    value.startsWith("http://") ||
    value.startsWith("mailto:") ||
    value.startsWith("#") ||
    value.startsWith("data:")
  );
}

function assertExistsInOutDir(outDir: string, basePrefixedUrl: string): boolean {
  const withoutHash = basePrefixedUrl.split("#")[0] ?? "";
  const withoutQuery = withoutHash.split("?")[0] ?? "";
  const rel = withoutQuery.startsWith(BASE) ? withoutQuery.slice(BASE.length) : withoutQuery;
  const target =
    rel === "" || rel.endsWith("/") ? path.join(outDir, rel, "index.html") : path.join(outDir, rel);
  return fs.existsSync(target);
}

function collectStyleText(nodes: readonly RootContent[]): string {
  let text = "";
  for (const node of nodes) {
    if (node.type === "text") {
      text += node.value;
    } else if (node.type === "element") {
      text += collectStyleText(node.children);
    }
  }
  return text;
}

interface UrlAudit {
  readonly badRootPaths: string[];
  readonly missingTargets: string[];
  readonly checkedPrefixedCount: number;
}

function auditTree(nodes: readonly RootContent[], relFile: string, outDir: string): UrlAudit {
  const badRootPaths: string[] = [];
  const missingTargets: string[] = [];
  let checkedPrefixedCount = 0;

  const checkUrl = (context: string, raw: string): void => {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || isExternalOrNonPath(trimmed)) {
      return;
    }
    if (trimmed.startsWith("/")) {
      if (!trimmed.startsWith(BASE)) {
        badRootPaths.push(`${relFile} ${context}: ${trimmed}`);
        return;
      }
      checkedPrefixedCount += 1;
      if (!assertExistsInOutDir(outDir, trimmed)) {
        missingTargets.push(`${relFile} ${context}: ${trimmed}`);
      }
    }
  };

  const walk = (children: readonly RootContent[]): void => {
    for (const node of children) {
      if (node.type !== "element") {
        continue;
      }
      for (const attr of ["href", "src"] as const) {
        const val = node.properties[attr];
        if (typeof val === "string") {
          checkUrl(`<${node.tagName} ${attr}>`, val);
        }
      }
      if (node.tagName === "style") {
        const css = collectStyleText(node.children);
        for (const match of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
          const urlVal = match[1];
          if (urlVal !== undefined) {
            checkUrl("<style url()>", urlVal);
          }
        }
      }
      walk(node.children);
    }
  };

  walk(nodes);
  return { badRootPaths, missingTargets, checkedPrefixedCount };
}

describe("base URL helpers", () => {
  it("normalizes base paths with leading and trailing slashes", () => {
    expect(normalizeBase(undefined)).toBe("/");
    expect(normalizeBase("")).toBe("/");
    expect(normalizeBase("/")).toBe("/");
    expect(normalizeBase("tote")).toBe("/tote/");
    expect(normalizeBase("/tote")).toBe("/tote/");
    expect(normalizeBase("/tote/")).toBe("/tote/");
  });

  it("prefixes internal paths with the active base without double-prefixing", () => {
    expect(withBase("/", "/")).toBe("/");
    expect(withBase("/docs/", "/")).toBe("/docs/");
    expect(withBase("/", "/tote/")).toBe("/tote/");
    expect(withBase("/docs/", "/tote/")).toBe("/tote/docs/");
    expect(withBase("/assets/system.css", "/tote/")).toBe("/tote/assets/system.css");
    expect(withBase("#install", "/tote/")).toBe("#install");
    expect(withBase("/tote/docs/", "/tote/")).toBe("/tote/docs/");
    expect(withBase("/tote-guide/", "/tote/")).toBe("/tote/tote-guide/");
  });

  it("rewrites repo markdown doc links using the provided base", () => {
    const docs = loadDocPages(undefined, BASE);
    const overview = docs.find((d) => d.slug === "overview");
    expect(overview?.href).toBe("/tote/docs/overview/");
    expect(overview?.html).toContain('href="/tote/docs/packages/mcp/"');
    expect(overview?.html).toContain('href="/tote/docs/skills/"');
    expect(overview?.html).toContain('href="/tote/docs/packages/cli/"');
    expect(overview?.html).not.toContain('href="/docs/');
  });
});

describe("static build with SITE_BASE=/tote/", () => {
  let outDir = "";

  beforeAll(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), "tote-site-base-"));
    // Vitest injects BASE_URL="/" into worker env, which Astro's prerender runtime reads
    // ahead of astro.config.mjs `base`. Strip Vitest's env vars to mirror a real CLI build.
    const buildEnv: NodeJS.ProcessEnv = { ...process.env };
    delete buildEnv["BASE_URL"];
    delete buildEnv["VITEST"];
    delete buildEnv["VITEST_MODE"];
    delete buildEnv["VITEST_POOL_ID"];
    delete buildEnv["VITEST_WORKER_ID"];
    buildEnv["ASTRO_TELEMETRY_DISABLED"] = "1";
    buildEnv["SITE_URL"] = "https://example.github.io";
    buildEnv["SITE_BASE"] = BASE;

    execFileSync(
      path.join(siteDir, "node_modules", ".bin", "astro"),
      ["build", "--outDir", outDir],
      {
        cwd: siteDir,
        env: buildEnv,
        stdio: "pipe",
      },
    );
  }, 180_000);

  afterAll(() => {
    if (outDir !== "") {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });

  it("prefixes every root-absolute internal href, src, and font url() with /tote/ and targets existing files", () => {
    const files = htmlFiles(outDir);
    expect(files.length).toBeGreaterThanOrEqual(13);

    const parser = unified().use(rehypeParse);
    const allBadRootPaths: string[] = [];
    const allMissingTargets: string[] = [];
    let totalPrefixedChecked = 0;

    for (const file of files) {
      const relFile = path.relative(outDir, file);
      const html = fs.readFileSync(file, "utf8");
      const tree = parser.parse(html);
      const result = auditTree(tree.children, relFile, outDir);
      allBadRootPaths.push(...result.badRootPaths);
      allMissingTargets.push(...result.missingTargets);
      totalPrefixedChecked += result.checkedPrefixedCount;
    }

    expect(allBadRootPaths).toEqual([]);
    expect(allMissingTargets).toEqual([]);
    expect(totalPrefixedChecked).toBeGreaterThan(100);

    const landingHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
    expect(landingHtml).toContain('href="/tote/assets/system.css"');
    expect(landingHtml).toContain('src="/tote/assets/system.js"');
    expect(landingHtml).toContain('src="/tote/assets/icons/claude-code.svg"');
    expect(landingHtml).toContain('url("/tote/assets/fonts/urbanist-latin-wght-normal.woff2")');
    expect(landingHtml).toContain('href="/tote/leaderboard/"');
    expect(landingHtml).toContain('<link rel="canonical" href="https://example.github.io/tote/">');
    expect(landingHtml).toContain('content="https://example.github.io/tote/og.png"');
    expect(fs.readFileSync(path.join(outDir, "sitemap.xml"), "utf8")).toContain(
      "<loc>https://example.github.io/tote/docs/</loc>",
    );

    const overviewHtml = fs.readFileSync(
      path.join(outDir, "docs", "overview", "index.html"),
      "utf8",
    );
    expect(overviewHtml).toContain('href="/tote/docs/packages/mcp/"');
    expect(overviewHtml).toContain('href="/tote/docs/skills/"');
  });
});
