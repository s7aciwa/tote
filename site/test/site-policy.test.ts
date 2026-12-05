import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PRODUCT_NAME, SITE_CONFIG } from "../src/config/site";

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

describe("site naming, style, and privacy policies", () => {
  it("keeps the product name in one config constant without Shopify", () => {
    expect(PRODUCT_NAME).toBe("Tote");
    expect(SITE_CONFIG.productName).toBe(PRODUCT_NAME);
    expect(PRODUCT_NAME.toLowerCase()).not.toContain("shopify");
    expect(SITE_CONFIG.shopifyUrl).toBe("https://www.shopify.com");
  });

  it("contains no em/en dashes, external fonts, or third-party trackers in site sources", () => {
    const srcDir = path.resolve(import.meta.dirname, "../src");
    const files = walkFiles(srcDir);
    expect(files.length).toBeGreaterThan(0);

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, "utf8");
      expect(content, `${filePath} must not contain em dash`).not.toContain("\u2014");
      expect(content, `${filePath} must not contain en dash`).not.toContain("\u2013");
      expect(content, `${filePath} must not load Google Fonts`).not.toContain("fonts.googleapis");
      expect(content, `${filePath} must not load fonts.gstatic`).not.toContain("fonts.gstatic");
      expect(content, `${filePath} must not include external scripts`).not.toMatch(
        /<script[^>]+src=["'](?:https?:)?\/\//i,
      );
      expect(content, `${filePath} must not include external stylesheets`).not.toMatch(
        /<link[^>]+rel=["']stylesheet["'][^>]+https?:/i,
      );
      expect(content, `${filePath} must not include Google Analytics`).not.toMatch(
        /googletagmanager|google-analytics|plausible\.io|segment\.com/i,
      );
      expect(content, `${filePath} must avoid overclaiming 'Complete benchmark'`).not.toMatch(
        /complete benchmark|legal compliance rules/i,
      );
    }
  });
});

describe("self-hosted assets", () => {
  const publicDir = path.resolve(import.meta.dirname, "../public");

  it("ships every font with its licence text", () => {
    const fontDir = path.join(publicDir, "assets", "fonts");
    const files = fs.readdirSync(fontDir);
    expect(files.filter((name) => name.endsWith(".woff2")).length).toBeGreaterThan(0);
    for (const licence of ["OFL-Urbanist.txt", "OFL-DM-Mono.txt"]) {
      const text = fs.readFileSync(path.join(fontDir, licence), "utf8");
      expect(text).toContain("SIL Open Font License");
    }
  });

  it("loads no script, stylesheet or font from another host", () => {
    for (const filePath of walkFiles(publicDir)) {
      if (!/\.(css|js|html|svg)$/.test(filePath)) continue;
      const content = fs.readFileSync(filePath, "utf8");
      expect(content, `${filePath} must not import from another host`).not.toMatch(
        /@import\s+(?:url\()?["']?https?:|import\(\s*["']https?:|<script[^>]+src=["']https?:/i,
      );
      expect(content, `${filePath} must not load Google Fonts`).not.toContain("fonts.googleapis");
    }
  });
});
