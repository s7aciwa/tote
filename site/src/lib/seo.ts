import fs from "node:fs";
import path from "node:path";
import { normalizeBase, withBase } from "./url";

/**
 * Returns the absolute URL of an internal path on the site origin, with the base path applied.
 * Example: absoluteUrl("/docs/", "https://toteagent.com", "/") is "https://toteagent.com/docs/".
 */
export function absoluteUrl(pathname: string, siteUrl: string, base: string): string {
  return new URL(withBase(pathname, base), siteUrl).href;
}

/**
 * Turns the page paths Astro reports after a build ("", "docs/", "404/") into site paths
 * ("/", "/docs/"), sorted, without duplicates and without the 404 page.
 */
export function sitemapPaths(pathnames: readonly string[]): string[] {
  const paths = new Set<string>();
  for (const raw of pathnames) {
    const trimmed = raw.replace(/^\/+|\/+$/g, "");
    if (trimmed === "404") continue;
    paths.add(trimmed === "" ? "/" : `/${trimmed}/`);
  }
  return [...paths].sort((a, b) => a.localeCompare(b));
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Renders a sitemap.xml (sitemaps.org 0.9) listing every page path on the site origin. */
export function sitemapXml(pathnames: readonly string[], siteUrl: string, base: string): string {
  const entries = sitemapPaths(pathnames).map(
    (pagePath) => `  <url><loc>${escapeXml(absoluteUrl(pagePath, siteUrl, base))}</loc></url>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n");
}

/** Renders a robots.txt that allows every crawler and points at the sitemap. */
export function robotsTxt(siteUrl: string, base: string): string {
  return [
    "User-agent: *",
    "Allow: /",
    "",
    `Sitemap: ${absoluteUrl("/sitemap.xml", siteUrl, base)}`,
    "",
  ].join("\n");
}

/**
 * Writes sitemap.xml and robots.txt into a finished build. Called from the Astro build hook in
 * astro.config.mjs with the pages Astro built, so the sitemap always matches the output.
 */
export function writeSeoFiles(
  outDir: string,
  pathnames: readonly string[],
  siteUrl: string,
  base: string,
): void {
  const normalizedBase = normalizeBase(base);
  fs.writeFileSync(
    path.join(outDir, "sitemap.xml"),
    sitemapXml(pathnames, siteUrl, normalizedBase),
  );
  fs.writeFileSync(path.join(outDir, "robots.txt"), robotsTxt(siteUrl, normalizedBase));
}
