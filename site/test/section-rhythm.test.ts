import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The kit (public/assets/system.css) makes every main > section and footer.closing one or two full
 * screens tall. The page CSS overrides that so every section is as tall as its content plus padding,
 * and the hero is at most one screen. These tests read the built pages, not the source.
 */

/** One style rule with the @media conditions it sits in ("" at the top level). */
interface CssRule {
  readonly media: string;
  /** The selector list split at its top-level commas, each in the compact form of normalize(). */
  readonly selectors: readonly string[];
  readonly declarations: ReadonlyMap<string, readonly string[]>;
}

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

/** Whitespace collapsed and dropped around ">" and ",", so source and minified CSS compare equal. */
function normalize(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/\s*([>,])\s*/g, "$1")
    .trim();
}

/** Splits a selector list at the commas outside parentheses. */
function splitSelectorList(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === "(") depth += 1;
    if (list[i] === ")") depth -= 1;
    if (list[i] === "," && depth === 0) {
      parts.push(list.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(list.slice(start));
  return parts.map(normalize);
}

/** Splits declarations "a: 1; b: 2" into a map of property to every value it is given, in order. */
function parseDeclarations(body: string): Map<string, string[]> {
  const declarations = new Map<string, string[]>();
  for (const part of body.split(";")) {
    const colon = part.indexOf(":");
    if (colon === -1) continue;
    const property = part.slice(0, colon).trim().toLowerCase();
    const value = normalize(part.slice(colon + 1));
    if (property === "") continue;
    declarations.set(property, [...(declarations.get(property) ?? []), value]);
  }
  return declarations;
}

/**
 * A small parser for the built page CSS: comments stripped, style rules collected with the @media
 * blocks around them. Enough for plain rules and nested @media; not a general CSS parser.
 */
function parseCss(css: string, media = "", rules: CssRule[] = []): CssRule[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let index = 0;
  while (index < source.length) {
    const open = source.indexOf("{", index);
    if (open === -1) break;
    const prelude = source.slice(index, open).trim();
    let depth = 1;
    let close = open + 1;
    while (close < source.length && depth > 0) {
      if (source[close] === "{") depth += 1;
      if (source[close] === "}") depth -= 1;
      close += 1;
    }
    const body = source.slice(open + 1, close - 1);
    if (prelude.startsWith("@media")) {
      parseCss(body, `${media} ${prelude}`.trim(), rules);
    } else if (!prelude.startsWith("@")) {
      rules.push({
        media,
        selectors: splitSelectorList(prelude),
        declarations: parseDeclarations(body),
      });
    }
    index = close;
  }
  return rules;
}

/** The page's own CSS in a built page: inline <style> blocks and bundled /_astro/ stylesheets. */
function pageCss(html: string): string {
  const inline = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(
    (match) => match[1] ?? "",
  );
  const linked = [...html.matchAll(/<link[^>]+href="([^"]*\/_astro\/[^"]+\.css)"/g)].map(
    (match) => {
      const href = match[1] ?? "";
      return fs.readFileSync(path.join(outDir, href.replace(/^.*\/_astro\//, "_astro/")), "utf8");
    },
  );
  return [...inline, ...linked].join("\n");
}

const VIEWPORT_UNIT = /\d(?:s|l|d)?vh\b/;
const SECTION_RULE = normalize("main > :is(section, .section):not(.hero, .section--hero)");
const HERO_RULE = normalize("main > :is(.hero, .section--hero)");

describe("section rhythm in the built site", () => {
  let landingRules: CssRule[] = [];

  beforeAll(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), "tote-site-rhythm-"));
    execFileSync(
      path.join(siteDir, "node_modules", ".bin", "astro"),
      ["build", "--outDir", outDir],
      {
        cwd: siteDir,
        env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" },
        stdio: "pipe",
      },
    );
    landingRules = parseCss(pageCss(fs.readFileSync(path.join(outDir, "index.html"), "utf8")));
  }, 180_000);

  afterAll(() => {
    if (outDir !== "") fs.rmSync(outDir, { recursive: true, force: true });
  });

  it("overrides the kit: every non-hero section and footer.closing is content height", () => {
    const override = landingRules.filter(
      (rule) =>
        rule.media === "" &&
        rule.selectors.includes(SECTION_RULE) &&
        rule.selectors.includes("footer.closing"),
    );
    expect(override.length).toBeGreaterThan(0);
    const last = override.at(-1);
    expect(last?.declarations.get("height")?.at(-1)).toBe("auto");
    expect(last?.declarations.get("min-height")?.at(-1)).toBe("0");
    expect(last?.declarations.get("padding")?.at(-1)).toContain("var(--sec-pad)");
  });

  it("gives no non-hero section a vh-based height or min-height at any width", () => {
    const html = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
    const sectionIds = [...html.matchAll(/<section\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1] ?? "");
    expect(sectionIds).toContain("checkout");

    /** True when the selector styles a non-hero section box itself, not something inside it. */
    function stylesSection(selector: string): boolean {
      if (selector === "footer.closing" || sectionIds.some((id) => selector === `#${id}`)) {
        return true;
      }
      if (!selector.startsWith("main>")) return false;
      const rest = selector.slice("main>".length).replace(":not(.hero,.section--hero)", "");
      if (rest.includes("hero")) return false;
      return !/[ >+~]/.test(rest.replace(/\([^()]*\)/g, "()"));
    }

    const sectionRules = landingRules.filter((rule) => rule.selectors.some(stylesSection));
    expect(sectionRules.length).toBeGreaterThan(0);
    for (const rule of sectionRules) {
      for (const property of ["height", "min-height"]) {
        for (const value of rule.declarations.get(property) ?? []) {
          expect(value, `${rule.media} ${rule.selectors.join(",")} { ${property} }`).not.toMatch(
            VIEWPORT_UNIT,
          );
        }
      }
    }
  });

  it("caps the hero at one screen of at most 880px", () => {
    const hero = landingRules.filter(
      (rule) => rule.media === "" && rule.selectors.length === 1 && rule.selectors[0] === HERO_RULE,
    );
    expect(hero.at(-1)?.declarations.get("height")?.at(-1)).toBe("min(100svh,880px)");
  });

  it("keeps the inner pages' sections out of the kit's main > section rule", () => {
    const inner = htmlFiles(outDir).filter((file) => path.relative(outDir, file) !== "index.html");
    expect(inner.length).toBeGreaterThan(0);
    for (const file of inner) {
      const html = fs.readFileSync(file, "utf8");
      expect(html, path.relative(outDir, file)).toMatch(
        /<main id="top" class="page">\s*<div class="wrap">/,
      );
    }
  });

  it("leaves no two-screen markers (.g2, --h, --hm) in the markup or the page CSS", () => {
    for (const file of htmlFiles(outDir)) {
      const html = fs.readFileSync(file, "utf8");
      const relative = path.relative(outDir, file);
      expect(html, relative).not.toMatch(/class="[^"]*\bg2m?\b[^"]*"/);
      expect(html, relative).not.toMatch(/style="[^"]*--hm?\s*:/);
      for (const rule of parseCss(pageCss(html))) {
        expect(rule.declarations.has("--h"), `${relative}: ${rule.selectors.join(",")}`).toBe(
          false,
        );
        expect(rule.declarations.has("--hm"), `${relative}: ${rule.selectors.join(",")}`).toBe(
          false,
        );
      }
    }
  });
});
