/**
 * Single source of truth for the project name and site metadata.
 * H-04 (final naming) is still open, so every page reads the product name from here.
 * Product name must never contain "Shopify" (see docs/research/R-03-terms.md).
 */
export const PRODUCT_NAME = "Tote" as const;

/** The production origin. Cloudflare Pages builds the `public` branch with SITE_URL set to it. */
export const DEFAULT_SITE_URL = "https://toteagent.com";

/** The source repository; the nav, the footer and the from-source install link to it. */
export const REPO_URL = "https://github.com/s7aciwa/tote";

/** The npm package of the CLI (`npx tote-agent web`); the command it installs is `tote`. */
export const NPM_CLI = "tote-agent";

/** The npm package of the MCP server. */
export const NPM_MCP = "tote-mcp";

/**
 * Returns the site origin from a raw SITE_URL value, falling back to {@link DEFAULT_SITE_URL}.
 * Throws when the value is not an http(s) URL, so a typo fails the build instead of
 * shipping broken canonical links. Any path, query or trailing slash is dropped: SITE_BASE
 * carries the path.
 */
export function resolveSiteUrl(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) {
    return DEFAULT_SITE_URL;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `SITE_URL must be an absolute URL such as ${DEFAULT_SITE_URL}, got "${trimmed}".`,
    );
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`SITE_URL must use https or http, got "${trimmed}".`);
  }
  return parsed.origin;
}

/** The origin every canonical, og:url, og:image and sitemap URL is built on. */
export const SITE_URL = resolveSiteUrl(process.env["SITE_URL"]);

export interface NavItem {
  readonly label: string;
  readonly href: string;
}

export const SITE_CONFIG = {
  productName: PRODUCT_NAME,
  siteUrl: SITE_URL,
  repoUrl: REPO_URL,
  npmCli: NPM_CLI,
  npmMcp: NPM_MCP,
  tagline: `${PRODUCT_NAME} is an open-source shopping agent that finds products with your constraints, compares honestly, builds the cart, and hands checkout to you; it never pays.`,
  indexName: "Agent Shopping Index",
  indexVersion: "v0",
  shopifyUrl: "https://www.shopify.com",
  ucpUrl: "https://ucp.dev",
  nav: [
    { label: "Overview", href: "/" },
    { label: "Docs", href: "/docs/" },
    { label: "Index", href: "/leaderboard/" },
    { label: "Traces", href: "/traces/" },
    { label: "Methodology", href: "/methodology/" },
  ] satisfies readonly NavItem[],
} as const;
