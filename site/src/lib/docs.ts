import fs from "node:fs";
import path from "node:path";
import {
  escapeHtml,
  renderMarkdown,
  type RenderedMarkdown,
  type ResolvedLink,
  type TocHeading,
} from "./markdown";
import { linkFirstShopifyHtml } from "./rehype-shopify";
import { getSiteBase, withBase } from "./url";

export type DocGroup = "Overview" | "Packages" | "Skills" | "Integrations";

export interface DocPage {
  readonly slug: string;
  readonly href: string;
  readonly group: DocGroup;
  readonly navLabel: string;
  readonly title: string;
  readonly description: string;
  readonly sourcePath: string;
  readonly html: string;
  readonly headings: readonly TocHeading[];
}

export interface RenderedDocument {
  readonly title: string;
  readonly sourcePath: string;
  readonly html: string;
  readonly headings: readonly TocHeading[];
}

export interface MethodologyFacts {
  readonly variantCount: number;
  readonly productCount: number;
  readonly storeCount: number;
  readonly taskCount: number;
  readonly groupCount: number;
  readonly metricCount: number;
  readonly cmrDenominator: number;
  readonly attemptsPerTask: number;
}

export interface LandingSnippets {
  /** The npx commands of the CLI from README.md, Install, With npx. */
  readonly npxCommands: string;
  /** The Claude Code command for the npm MCP server from README.md, Install, With npx. */
  readonly npxMcpCommand: string;
  /**
   * False while README.md, Install, With npx says the packages are "Not published yet", so the
   * page can point to the source install until the first npm release.
   */
  readonly npmPublished: boolean;
  /** The clone-and-run commands from README.md, Install, From source. */
  readonly sourceCommands: string;
  readonly cliExampleOutput: string;
  /** The direct-Node run commands from packages/cli/README.md, Run (ask, then search). */
  readonly cliRunCommands: string;
  /** The output layout of tote search from packages/cli/README.md. */
  readonly cliSearchOutput: string;
  readonly mcpRunCommands: string;
  readonly skillClaudeCommand: string;
  readonly skillCodexCommand: string;
  readonly skillGeminiCommand: string;
}

interface DocSourceSpec {
  readonly slug: string;
  readonly group: DocGroup;
  readonly navLabel: string;
  readonly sourcePath: string;
  readonly description: string;
}

/**
 * Resolves the Tote repository root by walking upward for `pnpm-workspace.yaml`.
 * Works from source files, Vitest, and bundled Astro prerender chunks.
 */
export function getRepoRoot(): string {
  const startDirs = [process.cwd(), import.meta.dirname];
  for (const startDir of startDirs) {
    let current = path.resolve(startDir);
    for (let depth = 0; depth < 10; depth += 1) {
      if (fs.existsSync(path.join(current, "pnpm-workspace.yaml"))) {
        return current;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }
  return path.resolve(import.meta.dirname, "../../..");
}

function listSubdirReadmes(repoRoot: string, parentDir: string): string[] {
  const dirPath = path.join(repoRoot, parentDir);
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    return [];
  }
  return fs
    .readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => fs.existsSync(path.join(dirPath, name, "README.md")))
    .sort((a, b) => a.localeCompare(b));
}

function extractSummarySentence(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const paragraph: string[] = [];
  let inCodeBlock = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) {
      continue;
    }
    if (line.startsWith("#")) {
      if (paragraph.length > 0) {
        break;
      }
      continue;
    }
    if (line.length === 0) {
      if (paragraph.length > 0) {
        break;
      }
      continue;
    }
    paragraph.push(line);
  }

  const joined = paragraph
    .join(" ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .trim();

  if (joined.length <= 180) {
    return joined;
  }
  return `${joined.slice(0, 177).trimEnd()}...`;
}

function discoverDocSpecs(repoRoot: string): DocSourceSpec[] {
  const specs: DocSourceSpec[] = [];

  if (fs.existsSync(path.join(repoRoot, "README.md"))) {
    specs.push({
      slug: "overview",
      group: "Overview",
      navLabel: "README",
      sourcePath: "README.md",
      description: "Project overview, example output, setup, and safety model.",
    });
  }

  for (const pkgName of listSubdirReadmes(repoRoot, "packages")) {
    specs.push({
      slug: `packages/${pkgName}`,
      group: "Packages",
      navLabel: `@tote/${pkgName}`,
      sourcePath: `packages/${pkgName}/README.md`,
      description: `Documentation for packages/${pkgName}.`,
    });
  }

  if (fs.existsSync(path.join(repoRoot, "skills", "README.md"))) {
    specs.push({
      slug: "skills",
      group: "Skills",
      navLabel: "Shared Skill",
      sourcePath: "skills/README.md",
      description: "Shared Agent Skill for Claude Code, Codex CLI, and Gemini CLI.",
    });
  }

  for (const integrationName of listSubdirReadmes(repoRoot, "integrations")) {
    const label = integrationName.charAt(0).toUpperCase() + integrationName.slice(1);
    specs.push({
      slug: `integrations/${integrationName}`,
      group: "Integrations",
      navLabel: label,
      sourcePath: `integrations/${integrationName}/README.md`,
      description: `Integration guide for ${label}.`,
    });
  }

  return specs;
}

function buildRouteMap(specs: readonly DocSourceSpec[], base: string): Map<string, string> {
  const routeMap = new Map<string, string>();
  for (const spec of specs) {
    const route = withBase(`/docs/${spec.slug}/`, base);
    const normalized = spec.sourcePath.replace(/\\/g, "/");
    routeMap.set(normalized, route);
    if (normalized.endsWith("/README.md")) {
      const dirKey = normalized.slice(0, -"/README.md".length);
      routeMap.set(dirKey, route);
      routeMap.set(`${dirKey}/`, route);
    }
  }
  routeMap.set("docs/index/methodology.md", withBase("/methodology/", base));
  return routeMap;
}

function createRepoLinkResolver(
  sourcePath: string,
  routeMap: ReadonlyMap<string, string>,
  base: string,
): (href: string) => ResolvedLink {
  const sourceDir = path.posix.dirname(sourcePath.replace(/\\/g, "/"));

  return (href: string): ResolvedLink => {
    if (/^[/\\]{2}/.test(href.replace(/\s+/g, ""))) {
      return { kind: "repo-ref", pathLabel: href };
    }
    if (href.startsWith("#")) {
      return { kind: "href", href, external: false };
    }
    if (href.startsWith("https://") || href.startsWith("http://") || href.startsWith("mailto:")) {
      return { kind: "href", href, external: href.startsWith("http") };
    }
    if (href.startsWith("/")) {
      return { kind: "href", href: withBase(href, base), external: false };
    }

    const hashIdx = href.indexOf("#");
    const rawTarget = hashIdx === -1 ? href : href.slice(0, hashIdx);
    const fragment = hashIdx === -1 ? "" : href.slice(hashIdx);

    const resolvedPosix = path.posix
      .normalize(path.posix.join(sourceDir === "." ? "" : sourceDir, rawTarget))
      .replace(/^\.\//, "");

    const mapped =
      routeMap.get(resolvedPosix) ?? routeMap.get(resolvedPosix.replace(/\/$/, "")) ?? undefined;
    if (mapped !== undefined) {
      return { kind: "href", href: `${mapped}${fragment}`, external: false };
    }

    return { kind: "repo-ref", pathLabel: resolvedPosix };
  };
}

/**
 * Loads and renders all repository documentation pages at build time from:
 * README.md, packages/star/README.md, skills/README.md, and integrations/star/README.md.
 */
export function loadDocPages(
  repoRoot: string = getRepoRoot(),
  base: string = getSiteBase(),
): readonly DocPage[] {
  const specs = discoverDocSpecs(repoRoot);
  const routeMap = buildRouteMap(specs, base);

  return specs.map((spec) => {
    const fullPath = path.join(repoRoot, spec.sourcePath);
    const raw = fs.readFileSync(fullPath, "utf8");
    const rendered: RenderedMarkdown = renderMarkdown(raw, {
      stripFirstH1: true,
      resolveLink: createRepoLinkResolver(spec.sourcePath, routeMap, base),
    });
    const summary = extractSummarySentence(raw);

    const title = rendered.title.length > 0 ? rendered.title : spec.navLabel;
    const navLabel =
      spec.group === "Integrations" && rendered.title.length > 0 ? rendered.title : spec.navLabel;

    return {
      slug: spec.slug,
      href: withBase(`/docs/${spec.slug}/`, base),
      group: spec.group,
      navLabel,
      title,
      description: summary.length > 0 ? summary : spec.description,
      sourcePath: spec.sourcePath,
      html: rendered.html,
      headings: rendered.headings,
    };
  });
}

/**
 * Builds escaped HTML card descriptions for `/docs/` in group display order,
 * linking the first standalone "Shopify" mention in display order to https://www.shopify.com.
 */
export function buildDocCardDescriptions(
  docs: readonly DocPage[],
  groupOrder: readonly DocGroup[],
): ReadonlyMap<string, string> {
  const descriptions = new Map<string, string>();
  let linkedFirstShopify = false;

  for (const group of groupOrder) {
    for (const doc of docs) {
      if (doc.group !== group) {
        continue;
      }
      const escaped = escapeHtml(doc.description);
      if (!linkedFirstShopify && /\bShopify\b/.test(doc.description)) {
        descriptions.set(doc.slug, linkFirstShopifyHtml(escaped, { fragment: true }));
        linkedFirstShopify = true;
      } else {
        descriptions.set(doc.slug, escaped);
      }
    }
  }

  return descriptions;
}

/**
 * Loads and renders `docs/index/methodology.md` directly at build time.
 */
export function loadMethodology(
  repoRoot: string = getRepoRoot(),
  base: string = getSiteBase(),
): RenderedDocument {
  const sourcePath = "docs/index/methodology.md";
  const fullPath = path.join(repoRoot, sourcePath);
  const raw = fs.readFileSync(fullPath, "utf8");
  const specs = discoverDocSpecs(repoRoot);
  const routeMap = buildRouteMap(specs, base);

  const rendered = renderMarkdown(raw, {
    stripFirstH1: true,
    resolveLink: createRepoLinkResolver(sourcePath, routeMap, base),
  });

  return {
    title: rendered.title.length > 0 ? rendered.title : "Agent Shopping Index Methodology",
    sourcePath,
    html: rendered.html,
    headings: rendered.headings,
  };
}

function matchPositiveInt(source: string, pattern: RegExp, label: string): number {
  const match = pattern.exec(source);
  const group = match?.[1];
  if (group === undefined) {
    throw new Error(`Could not extract ${label} from docs/index/methodology.md.`);
  }
  const value = Number.parseInt(group, 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid ${label} extracted from docs/index/methodology.md: ${group}`);
  }
  return value;
}

/**
 * Extracts key numerical facts directly from `docs/index/methodology.md` at build time
 * so landing, docs, methodology, and leaderboard prose cannot drift from the spec.
 */
export function extractMethodologyFacts(repoRoot: string = getRepoRoot()): MethodologyFacts {
  const raw = fs.readFileSync(path.join(repoRoot, "docs", "index", "methodology.md"), "utf8");

  const catalogMatch =
    /synthetic catalog of (\d+) variants across (\d+) products in (\d+) store/i.exec(raw);
  const variantCount = matchPositiveInt(catalogMatch?.[0] ?? "", /(\d+) variants/i, "variantCount");
  const productCount = matchPositiveInt(catalogMatch?.[0] ?? "", /(\d+) products/i, "productCount");
  const storeCount = matchPositiveInt(catalogMatch?.[0] ?? "", /(\d+) store/i, "storeCount");

  const suiteMatch = /comprises (\d+) task templates across (\d+) constraint groups/i.exec(raw);
  const taskCount = matchPositiveInt(suiteMatch?.[0] ?? "", /(\d+) task templates/i, "taskCount");
  const groupCount = matchPositiveInt(
    suiteMatch?.[0] ?? "",
    /(\d+) constraint groups/i,
    "groupCount",
  );

  const metricCount = matchPositiveInt(raw, /using (\d+) distinct metrics/i, "metricCount");
  const cmrDenominator = matchPositiveInt(raw, /CMR\s*=\s*\([^/]+\/\s*(\d+)\)/i, "cmrDenominator");
  const attemptsPerTask = matchPositiveInt(raw, /(\d+) repeat runs per task/i, "attemptsPerTask");

  return {
    variantCount,
    productCount,
    storeCount,
    taskCount,
    groupCount,
    metricCount,
    cmrDenominator,
    attemptsPerTask,
  };
}

function extractCodeBlockAfterHeading(
  markdown: string,
  headingPattern: RegExp,
  options?: { readonly lang?: string; readonly index?: number },
): string {
  const lines = markdown.split(/\r?\n/);
  let headingLineIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line !== undefined && headingPattern.test(line.trim())) {
      headingLineIndex = i;
      break;
    }
  }
  if (headingLineIndex === -1) {
    throw new Error(
      `Could not find heading matching ${String(headingPattern)} in markdown source.`,
    );
  }

  const targetIndex = options?.index ?? 0;
  let matchCount = 0;
  let inFence = false;
  let fenceLang = "";
  let buffer: string[] = [];

  for (let i = headingLineIndex + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!inFence && /^#{1,3}\s+/.test(trimmed)) {
      break;
    }

    if (!inFence && trimmed.startsWith("```")) {
      inFence = true;
      fenceLang = trimmed.slice(3).trim();
      buffer = [];
      continue;
    }

    if (inFence && trimmed.startsWith("```")) {
      inFence = false;
      const langMatches = options?.lang === undefined || fenceLang === options.lang;
      if (langMatches) {
        if (matchCount === targetIndex) {
          return buffer.join("\n").trim();
        }
        matchCount += 1;
      }
      buffer = [];
      continue;
    }

    if (inFence) {
      buffer.push(line);
    }
  }

  throw new Error(
    `Could not extract code block #${String(targetIndex)} after heading ${String(headingPattern)}.`,
  );
}

/** Returns the text between the first heading matching `headingPattern` and the next heading. */
function sectionAfterHeading(markdown: string, headingPattern: RegExp): string {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => headingPattern.test(line.trim()));
  if (start === -1) {
    throw new Error(
      `Could not find heading matching ${String(headingPattern)} in markdown source.`,
    );
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,6}\s+/.test(line.trim()));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/**
 * Extracts install and usage commands directly from README.md, packages/mcp/README.md,
 * and skills/README.md at build time so landing page commands never drift from docs.
 */
export function extractLandingSnippets(repoRoot: string = getRepoRoot()): LandingSnippets {
  const rootReadme = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");
  const mcpReadme = fs.readFileSync(path.join(repoRoot, "packages", "mcp", "README.md"), "utf8");
  const cliReadme = fs.readFileSync(path.join(repoRoot, "packages", "cli", "README.md"), "utf8");
  const skillsReadme = fs.readFileSync(path.join(repoRoot, "skills", "README.md"), "utf8");

  return {
    npxCommands: extractCodeBlockAfterHeading(rootReadme, /^###\s+With npx$/, {
      lang: "sh",
      index: 0,
    }),
    npxMcpCommand: extractCodeBlockAfterHeading(rootReadme, /^###\s+With npx$/, {
      lang: "sh",
      index: 1,
    }),
    npmPublished: !/not published yet/i.test(sectionAfterHeading(rootReadme, /^###\s+With npx$/)),
    sourceCommands: extractCodeBlockAfterHeading(rootReadme, /^###\s+From source$/, {
      lang: "sh",
    }),
    cliExampleOutput: extractCodeBlockAfterHeading(rootReadme, /^##\s+Example$/, {
      lang: "",
      index: 0,
    }),
    cliRunCommands: extractCodeBlockAfterHeading(cliReadme, /^##\s+Run$/, { lang: "sh", index: 1 }),
    cliSearchOutput: extractCodeBlockAfterHeading(cliReadme, /^##\s+Output of tote search$/, {
      lang: "",
    }),
    mcpRunCommands: extractCodeBlockAfterHeading(mcpReadme, /^##\s+Running$/, { lang: "sh" }),
    skillClaudeCommand: extractCodeBlockAfterHeading(skillsReadme, /^###\s+Claude Code$/, {
      lang: "sh",
    }),
    skillCodexCommand: extractCodeBlockAfterHeading(skillsReadme, /^###\s+Codex CLI$/, {
      lang: "sh",
    }),
    skillGeminiCommand: extractCodeBlockAfterHeading(skillsReadme, /^###\s+Gemini CLI$/, {
      lang: "sh",
    }),
  };
}
