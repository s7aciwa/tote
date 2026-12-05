import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Element, RootContent } from "hast";
import rehypeParse from "rehype-parse";
import { unified } from "unified";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The design kit's placeholder pattern, copied from site/public/assets/system.js (PLACEHOLDER).
 * system.js marks any visible text that matches it as a left-over placeholder. On this site that
 * must only happen inside code and docs prose, where a bracket is real notation.
 */
const PLACEHOLDER =
  /\[[^\]\n]{1,60}\]|\((?:sample|placeholder|example)[^)]{0,30}\)|\bsample (?:figure|price|name|quote|number|photo|page)s?\b|\bplaceholder\b|\bnames and figures\b|\b(?:are|is) (?:examples?|illustrative|invented)\b|\bfor illustration\b|\b(?:made|drawn|rendered) in code\b|\bphotographs? (?:follow|to follow|coming)\b|\bto be replaced\b|[\w.+-]+@[\w-]+\.example\b|\bwww\.[\w-]+\.example\b/i;

/** Elements whose text system.js skips, plus the places where brackets are real notation. */
const SKIPPED_TAGS = new Set(["script", "style", "template", "noscript", "pre", "code"]);

const siteDir = path.resolve(import.meta.dirname, "..");
let outDir = "";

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
  return results;
}

function isSkipped(node: Element): boolean {
  if (SKIPPED_TAGS.has(node.tagName)) return true;
  const className = node.properties.className;
  return Array.isArray(className) && className.includes("prose");
}

/** Collects every visible text node and image alt that the kit would mark as a placeholder. */
function placeholderHits(nodes: readonly RootContent[], hits: string[]): void {
  for (const node of nodes) {
    if (node.type === "text") {
      if (PLACEHOLDER.test(node.value)) hits.push(node.value.trim());
    } else if (node.type === "element") {
      if (isSkipped(node)) continue;
      const alt = node.properties.alt;
      if (node.tagName === "img" && typeof alt === "string" && PLACEHOLDER.test(alt)) {
        hits.push(`img alt: ${alt}`);
      }
      placeholderHits(node.children, hits);
    }
  }
}

describe("built pages", () => {
  beforeAll(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), "tote-site-dist-"));
    execFileSync(
      path.join(siteDir, "node_modules", ".bin", "astro"),
      ["build", "--outDir", outDir],
      {
        cwd: siteDir,
        env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" },
        stdio: "pipe",
      },
    );
  }, 180_000);

  afterAll(() => {
    if (outDir !== "") fs.rmSync(outDir, { recursive: true, force: true });
  });

  it("show no placeholder-like text outside code and docs prose", () => {
    const files = htmlFiles(outDir);
    expect(files.length).toBeGreaterThan(0);
    const parser = unified().use(rehypeParse);
    for (const file of files) {
      const tree = parser.parse(fs.readFileSync(file, "utf8"));
      const hits: string[] = [];
      placeholderHits(tree.children, hits);
      expect(hits, path.relative(outDir, file)).toEqual([]);
    }
  });
});
