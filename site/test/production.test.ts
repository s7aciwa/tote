import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Element, Root, RootContent } from "hast";
import rehypeParse from "rehype-parse";
import { unified } from "unified";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_SITE_URL,
  NPM_CLI,
  NPM_MCP,
  REPO_URL,
  SITE_CONFIG,
  resolveSiteUrl,
} from "../src/config/site";
import { absoluteUrl, robotsTxt, sitemapPaths, sitemapXml } from "../src/lib/seo";

const PROD_URL = "https://toteagent.com";
const siteDir = path.resolve(import.meta.dirname, "..");

/** Hosts a link in the nav, the footer or the install section may point to (subdomains too). */
const ALLOWED_LINK_HOSTS = ["github.com", "npmjs.com", "shopify.com", "toteagent.com"];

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

function elements(nodes: readonly RootContent[], out: Element[] = []): Element[] {
  for (const node of nodes) {
    if (node.type === "element") {
      out.push(node);
      elements(node.children, out);
    }
  }
  return out;
}

function textOf(nodes: readonly RootContent[]): string {
  let text = "";
  for (const node of nodes) {
    if (node.type === "text") text += node.value;
    else if (node.type === "element") text += textOf(node.children);
  }
  return text;
}

function attr(el: Element, name: string): string | undefined {
  const value = el.properties[name];
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.join(" ");
  return undefined;
}

function hasClass(el: Element, name: string): boolean {
  const className = el.properties.className;
  return Array.isArray(className) && className.includes(name);
}

function parse(file: string): Root {
  return unified().use(rehypeParse).parse(fs.readFileSync(file, "utf8"));
}

/** The page's own URL on PROD_URL, from its place in the output directory. */
function expectedPageUrl(outDir: string, file: string): string {
  const rel = path.relative(outDir, file).split(path.sep).join("/");
  const dir = rel === "index.html" ? "" : rel.replace(/index\.html$/, "");
  return `${PROD_URL}/${dir}`;
}

interface HeaderRule {
  readonly pattern: string;
  readonly headers: ReadonlyMap<string, string>;
}

/** Parses a Cloudflare Pages _headers file: an unindented URL pattern, then indented "Name: value" lines. */
function parseHeadersFile(text: string): HeaderRule[] {
  const rules: { pattern: string; headers: Map<string, string> }[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: new Map() });
      continue;
    }
    const current = rules.at(-1);
    const colon = line.indexOf(":");
    if (current === undefined || colon === -1) throw new Error(`Bad _headers line: ${line}`);
    current.headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return rules;
}

/** Splits a CSP header into directive name and source list. */
function parseCsp(value: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of value.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name !== undefined && name !== "") directives.set(name, sources);
  }
  return directives;
}

/** The source list that governs `directive`, falling back to default-src as browsers do. */
function sourcesFor(csp: ReadonlyMap<string, string[]>, directive: string): string[] {
  return csp.get(directive) ?? csp.get("default-src") ?? [];
}

/** True when a URL as written in the page is allowed by a source list (only 'self' and data: are used). */
function urlAllowed(sources: readonly string[], raw: string): boolean {
  if (raw.startsWith("data:")) return sources.includes("data:");
  const url = new URL(raw, `${PROD_URL}/`);
  if (url.origin === PROD_URL) return sources.includes("'self'");
  return sources.some((source) => source === url.origin || source === url.host);
}

function hostAllowed(href: string): boolean {
  if (!/^https?:\/\//.test(href)) return true;
  const host = new URL(href).hostname;
  return ALLOWED_LINK_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

describe("site config", () => {
  it("names the production origin, the repository and the npm packages", () => {
    expect(DEFAULT_SITE_URL).toBe(PROD_URL);
    expect(REPO_URL).toBe("https://github.com/s7aciwa/tote");
    expect(NPM_CLI).toBe("tote-agent");
    expect(NPM_MCP).toBe("tote-mcp");
    expect(SITE_CONFIG.repoUrl).toBe(REPO_URL);
  });

  it("reads SITE_URL as an origin and rejects values that are not http(s) URLs", () => {
    expect(resolveSiteUrl(undefined)).toBe(PROD_URL);
    expect(resolveSiteUrl("  ")).toBe(PROD_URL);
    expect(resolveSiteUrl("https://toteagent.com/")).toBe(PROD_URL);
    expect(resolveSiteUrl("https://example.github.io/tote/")).toBe("https://example.github.io");
    expect(() => resolveSiteUrl("toteagent.com")).toThrow(/absolute URL/);
    expect(() => resolveSiteUrl("ftp://toteagent.com")).toThrow(/https or http/);
  });
});

describe("sitemap and robots helpers", () => {
  it("builds absolute URLs with the base path", () => {
    expect(absoluteUrl("/", PROD_URL, "/")).toBe(`${PROD_URL}/`);
    expect(absoluteUrl("/docs/", PROD_URL, "/")).toBe(`${PROD_URL}/docs/`);
    expect(absoluteUrl("/docs/", "https://example.github.io", "/tote/")).toBe(
      "https://example.github.io/tote/docs/",
    );
  });

  it("lists page paths without the 404 page and escapes XML", () => {
    expect(sitemapPaths(["", "docs/", "404/", "docs/", "/methodology/"])).toEqual([
      "/",
      "/docs/",
      "/methodology/",
    ]);
    expect(sitemapXml(["a&b/"], PROD_URL, "/")).toContain(`<loc>${PROD_URL}/a&amp;b/</loc>`);
    expect(robotsTxt(PROD_URL, "/")).toBe(
      `User-agent: *\nAllow: /\n\nSitemap: ${PROD_URL}/sitemap.xml\n`,
    );
  });
});

describe("production build (SITE_URL=https://toteagent.com, SITE_BASE=/)", () => {
  let outDir = "";
  let pages: string[] = [];

  beforeAll(() => {
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), "tote-site-prod-"));
    // Vitest's BASE_URL would override astro.config.mjs `base` (see base-path.test.ts).
    const dropped = new Set([
      "BASE_URL",
      "VITEST",
      "VITEST_MODE",
      "VITEST_POOL_ID",
      "VITEST_WORKER_ID",
    ]);
    const env: NodeJS.ProcessEnv = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !dropped.has(key)),
    );
    env["ASTRO_TELEMETRY_DISABLED"] = "1";
    env["SITE_URL"] = PROD_URL;
    env["SITE_BASE"] = "/";
    execFileSync(
      path.join(siteDir, "node_modules", ".bin", "astro"),
      ["build", "--outDir", outDir],
      {
        cwd: siteDir,
        env,
        stdio: "pipe",
      },
    );
    pages = htmlFiles(outDir);
  }, 180_000);

  afterAll(() => {
    if (outDir !== "") fs.rmSync(outDir, { recursive: true, force: true });
  });

  it("gives every page a canonical URL and og:url on SITE_URL, and an absolute og:image", () => {
    const indexed = pages.filter((file) => path.basename(file) !== "404.html");
    expect(indexed.length).toBeGreaterThanOrEqual(13);
    for (const file of indexed) {
      const all = elements(parse(file).children);
      const canonical = all.filter(
        (el) => el.tagName === "link" && attr(el, "rel") === "canonical",
      );
      const ogUrl = all.filter((el) => el.tagName === "meta" && attr(el, "property") === "og:url");
      const ogImage = all.find(
        (el) => el.tagName === "meta" && attr(el, "property") === "og:image",
      );
      const expected = expectedPageUrl(outDir, file);
      expect(
        canonical.map((el) => attr(el, "href")),
        file,
      ).toEqual([expected]);
      expect(
        ogUrl.map((el) => attr(el, "content")),
        file,
      ).toEqual([expected]);
      expect(ogImage && attr(ogImage, "content"), file).toBe(`${PROD_URL}/og.png`);
    }
    expect(fs.existsSync(path.join(outDir, "og.png"))).toBe(true);
  });

  it("ships a 404 page with noindex and no canonical URL", () => {
    const file = path.join(outDir, "404.html");
    expect(fs.existsSync(file)).toBe(true);
    const all = elements(parse(file).children);
    expect(all.some((el) => el.tagName === "link" && attr(el, "rel") === "canonical")).toBe(false);
    expect(
      all.some(
        (el) =>
          el.tagName === "meta" &&
          attr(el, "name") === "robots" &&
          attr(el, "content") === "noindex",
      ),
    ).toBe(true);
    expect(textOf(parse(file).children)).toContain("This page does not exist");
  });

  it("writes robots.txt and a sitemap with every indexed page", () => {
    expect(fs.readFileSync(path.join(outDir, "robots.txt"), "utf8")).toContain(
      `Sitemap: ${PROD_URL}/sitemap.xml`,
    );
    const sitemap = fs.readFileSync(path.join(outDir, "sitemap.xml"), "utf8");
    const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    const expected = pages
      .filter((file) => path.basename(file) !== "404.html")
      .map((file) => expectedPageUrl(outDir, file))
      .sort((a, b) => a.localeCompare(b));
    expect(locs).toEqual(expected);
  });

  it("serves the security and cache headers Cloudflare Pages reads from _headers", () => {
    const rules = parseHeadersFile(fs.readFileSync(path.join(outDir, "_headers"), "utf8"));
    const all = rules.find((rule) => rule.pattern === "/*");
    expect(all).toBeDefined();
    expect(all?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(all?.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(all?.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(all?.headers.get("permissions-policy")).toMatch(/camera=\(\)/);
    const csp = parseCsp(all?.headers.get("content-security-policy") ?? "");
    expect(csp.get("default-src")).toEqual(["'self'"]);
    expect(csp.get("script-src")).toEqual(["'self'"]);
    for (const [, sources] of csp) {
      for (const source of sources) {
        expect(source, "the policy names no other host").toMatch(/^'|^data:$/);
      }
    }

    const cacheOf = (pattern: string): string | undefined =>
      rules.find((rule) => rule.pattern === pattern)?.headers.get("cache-control");
    expect(cacheOf("/_astro/*")).toMatch(/max-age=31536000.*immutable/);
    expect(cacheOf("/assets/fonts/*")).toMatch(/max-age=31536000.*immutable/);
    for (const html of ["/", "/*/", "/404.html"]) {
      expect(cacheOf(html)).toMatch(/max-age=0/);
    }
    // Cloudflare joins a header set by two matching rules, so no Cache-Control rule may overlap.
    expect(all?.headers.has("cache-control")).toBe(false);
  });

  it("uses only scripts, styles, fonts and images the Content-Security-Policy allows", () => {
    const rules = parseHeadersFile(fs.readFileSync(path.join(outDir, "_headers"), "utf8"));
    const csp = parseCsp(
      rules.find((rule) => rule.pattern === "/*")?.headers.get("content-security-policy") ?? "",
    );
    const blocked: string[] = [];
    let checked = 0;

    for (const file of pages) {
      const rel = path.relative(outDir, file);
      for (const el of elements(parse(file).children)) {
        const check = (directive: string, raw: string | undefined, what: string): void => {
          checked += 1;
          if (raw === undefined) {
            if (!sourcesFor(csp, directive).includes("'unsafe-inline'")) {
              blocked.push(`${rel}: inline ${what} needs 'unsafe-inline' in ${directive}`);
            }
          } else if (!urlAllowed(sourcesFor(csp, directive), raw)) {
            blocked.push(`${rel}: ${what} ${raw} not allowed by ${directive}`);
          }
        };
        const rel_ = attr(el, "rel") ?? "";
        if (el.tagName === "script") {
          check("script-src", attr(el, "src"), "script");
        } else if (el.tagName === "style") {
          check("style-src", undefined, "<style>");
          for (const m of textOf(el.children).matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
            if (m[1] !== undefined) check("font-src", m[1], "font");
          }
        } else if (el.tagName === "link" && rel_ === "stylesheet") {
          check("style-src", attr(el, "href"), "stylesheet");
        } else if (el.tagName === "link" && rel_ === "modulepreload") {
          check("script-src", attr(el, "href"), "module");
        } else if (el.tagName === "link" && rel_ === "preload") {
          check(
            attr(el, "as") === "font" ? "font-src" : "default-src",
            attr(el, "href"),
            "preload",
          );
        } else if (el.tagName === "img") {
          check("img-src", attr(el, "src"), "image");
        }
        if (attr(el, "style") !== undefined) check("style-src", undefined, "style attribute");
        for (const key of Object.keys(el.properties)) {
          if (/^on[A-Z]/.test(key)) blocked.push(`${rel}: inline event handler ${key}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(blocked).toEqual([]);
  });

  it("links only to github.com, npmjs.com, shopify.com and toteagent.com from the nav, footer and install", () => {
    const outside: string[] = [];
    let regions = 0;
    for (const file of pages) {
      for (const el of elements(parse(file).children)) {
        const isRegion =
          (el.tagName === "header" && hasClass(el, "nav")) ||
          el.tagName === "footer" ||
          attr(el, "id") === "install";
        if (!isRegion) continue;
        regions += 1;
        for (const link of elements(el.children)) {
          const href = link.tagName === "a" ? attr(link, "href") : undefined;
          if (href !== undefined && !hostAllowed(href))
            outside.push(`${path.relative(outDir, file)}: ${href}`);
        }
      }
    }
    expect(regions).toBeGreaterThanOrEqual(pages.length * 2);
    expect(outside).toEqual([]);
  });

  it("links GitHub from the nav and the footer of every page", () => {
    for (const file of pages) {
      const all = elements(parse(file).children);
      for (const region of [
        all.find((el) => el.tagName === "header" && hasClass(el, "nav")),
        all.find((el) => el.tagName === "footer"),
      ]) {
        expect(region, file).toBeDefined();
        const github = elements(region?.children ?? []).filter(
          (el) => el.tagName === "a" && attr(el, "href") === REPO_URL,
        );
        expect(
          github.map((el) => textOf(el.children).trim()),
          file,
        ).toEqual(["GitHub"]);
      }
    }
  });

  it("shows the npx install first, then the MCP command, then the source install from REPO_URL", () => {
    const install = elements(parse(path.join(outDir, "index.html")).children).find(
      (el) => attr(el, "id") === "install",
    );
    expect(install).toBeDefined();
    const codes = elements(install?.children ?? [])
      .filter((el) => el.tagName === "code")
      .map((el) => textOf(el.children));
    expect(codes[0]).toContain(`npx -y ${NPM_CLI} web`);
    expect(codes[0]).toContain(`npx -y ${NPM_CLI} ask "`);
    expect(codes[1]).toBe(`claude mcp add --transport stdio tote -- npx -y ${NPM_MCP}`);
    expect(codes[2]).toContain(`git clone ${REPO_URL}.git`);
  });
});
