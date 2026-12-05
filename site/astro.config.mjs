import process from "node:process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import { SITE_URL } from "./src/config/site.ts";
import { writeSeoFiles } from "./src/lib/seo.ts";

function normalizeBase(raw) {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0 || trimmed === "/") {
    return "/";
  }
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

const siteBase = normalizeBase(process.env.SITE_BASE);

/** Writes sitemap.xml and robots.txt from the pages Astro built (no external dependency). */
const seoFiles = {
  name: "tote-seo-files",
  hooks: {
    "astro:build:done": ({ dir, pages }) => {
      writeSeoFiles(
        fileURLToPath(dir),
        pages.map((page) => page.pathname),
        SITE_URL,
        siteBase,
      );
    },
  },
};

export default defineConfig({
  site: SITE_URL,
  base: siteBase,
  output: "static",
  integrations: [seoFiles],
  trailingSlash: "always",
  build: {
    format: "directory",
    inlineStylesheets: "always",
  },
  vite: {
    server: {
      host: "127.0.0.1",
    },
  },
});
