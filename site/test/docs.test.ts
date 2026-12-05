import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildDocCardDescriptions,
  extractLandingSnippets,
  extractMethodologyFacts,
  loadDocPages,
  loadMethodology,
  type DocGroup,
  type DocPage,
} from "../src/lib/docs";

describe("repo markdown loaders", () => {
  it("generates docs pages from README.md, packages, skills, and integrations", () => {
    const docs = loadDocPages();
    const slugs = docs.map((d) => d.slug);

    expect(slugs).toContain("overview");
    expect(slugs).toContain("packages/core");
    expect(slugs).toContain("packages/agent");
    expect(slugs).toContain("packages/cli");
    expect(slugs).toContain("packages/mcp");
    expect(slugs).toContain("packages/bot-telegram");
    expect(slugs).toContain("skills");
    expect(slugs).toContain("integrations/hermes");
    expect(slugs).toContain("integrations/openclaw");

    const overview = docs.find((d) => d.slug === "overview");
    expect(overview).toBeDefined();
    expect(overview?.html).toContain('href="/docs/packages/mcp/"');
    expect(overview?.html).toContain('href="/docs/skills/"');
    expect(overview?.html).toContain('href="/docs/packages/cli/"');
    expect(overview?.html).not.toContain('href="packages/mcp/README.md"');
    expect(overview?.html).not.toContain('href="docs/adr/001-architecture.md"');

    const mcpDoc = docs.find((d) => d.slug === "packages/mcp");
    expect(mcpDoc?.description).toContain("start_request");
    const openclawDoc = docs.find((d) => d.slug === "integrations/openclaw");
    expect(openclawDoc?.navLabel).toBe("OpenClaw");
  });

  it("renders docs/index/methodology.md with section headings and derives numerical facts", () => {
    const methodology = loadMethodology();
    expect(methodology.sourcePath).toBe("docs/index/methodology.md");
    expect(methodology.title).toContain("Agent Shopping Index v0");
    expect(methodology.headings.some((h) => h.text.includes("Evaluation Metrics"))).toBe(true);
    expect(methodology.html).toContain("table-scroll");

    const facts = extractMethodologyFacts();
    expect(facts).toEqual({
      variantCount: 34,
      productCount: 28,
      storeCount: 5,
      taskCount: 25,
      groupCount: 6,
      metricCount: 9,
      cmrDenominator: 21,
      attemptsPerTask: 3,
    });
  });

  it("extracts CLI, MCP, and skill commands directly from repository READMEs and uses all of them on the landing page", () => {
    const snippets = extractLandingSnippets();
    expect(snippets.npxCommands).toContain("npx -y tote-agent web");
    expect(snippets.npxMcpCommand).toBe("claude mcp add --transport stdio tote -- npx -y tote-mcp");
    expect(typeof snippets.npmPublished).toBe("boolean");
    expect(snippets.sourceCommands).toContain("git clone https://github.com/s7aciwa/tote.git");
    expect(snippets.cliExampleOutput).toContain("satisfies_pending_shipping");
    expect(snippets.cliRunCommands).toContain("node packages/cli/bin/tote.js search");
    expect(snippets.cliSearchOutput).toMatch(/^TITLE\s+PRICE\s+SHOP\s+AVAILABLE/);
    expect(snippets.mcpRunCommands).toContain("node packages/mcp/bin/tote-mcp.js");
    expect(snippets.skillClaudeCommand).toContain("cp -R skills/tote");
    expect(snippets.skillCodexCommand).toContain(".agents/skills");
    expect(snippets.skillGeminiCommand).toContain(".gemini/skills");

    const landingSource = fs.readFileSync(
      path.resolve(import.meta.dirname, "../src/pages/index.astro"),
      "utf8",
    );
    for (const key of Object.keys(snippets)) {
      expect(landingSource, `Landing page must render snippets.${key}`).toContain(
        `snippets.${key}`,
      );
    }
  });

  it("links the first Shopify mention on /docs/ cards in group display order", () => {
    const groups: readonly DocGroup[] = ["Overview", "Packages", "Skills", "Integrations"];
    const sampleDocs: readonly DocPage[] = [
      {
        slug: "packages/cli",
        href: "/docs/packages/cli/",
        group: "Packages",
        navLabel: "@tote/cli",
        title: "@tote/cli",
        description: "Runs Shopify Global Catalog search.",
        sourcePath: "packages/cli/README.md",
        html: "",
        headings: [],
      },
      {
        slug: "overview",
        href: "/docs/overview/",
        group: "Overview",
        navLabel: "README",
        title: "Tote",
        description: "Open-source shopping agent on Shopify's UCP.",
        sourcePath: "README.md",
        html: "",
        headings: [],
      },
    ];

    const descriptions = buildDocCardDescriptions(sampleDocs, groups);
    expect(descriptions.get("overview")).toContain(
      '<a href="https://www.shopify.com" rel="noopener noreferrer">Shopify</a>',
    );
    expect(descriptions.get("packages/cli")).toBe("Runs Shopify Global Catalog search.");
  });
});
