import { describe, expect, it } from "vitest";
import { escapeHtml, renderMarkdown, sanitizeUrl, slugifyHeading } from "../src/lib/markdown";

describe("markdown renderer", () => {
  it("escapes raw HTML and blocks unsafe URL schemes including entity and protocol-relative probes", () => {
    const md = [
      "# <script>alert(1)</script> Safe Doc",
      "",
      '<script>alert("xss")</script>',
      "<img src=x onerror=alert(1)>",
      "",
      "[click](javascript:alert(1))",
      "[entity](&#106;avascript:alert(1))",
      "[tab](java&#x09;script:alert(1))",
      "[angle](<javascript:alert(1)>)",
      "[data](data:text/html,<script>alert(1)</script>)",
      "[proto](//evil.example/x)",
      "[slashback](/\\evil.example/x)",
      "[doubleback](\\\\evil.example/x)",
      "![img](javascript:alert(2))",
    ].join("\n");

    const rendered = renderMarkdown(md, { stripFirstH1: true });
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toMatch(/(&lt;|&#x3C;)script/);
    expect(rendered.html).not.toContain("<img ");
    expect(rendered.html).not.toContain("javascript:");
    expect(rendered.html).not.toContain("data:text/html");
    expect(rendered.html).not.toContain('href="//evil.example/x"');
    expect(rendered.html).not.toContain('href="/\\evil.example/x"');
    expect(rendered.html).not.toContain('href="\\\\evil.example/x"');
    expect(rendered.html).toContain("proto");
    expect(rendered.html).toContain("slashback");
    expect(rendered.html).toContain("doubleback");
    expect(rendered.html).toContain("entity");
  });

  it("never emits external or repo-relative <img> tags", () => {
    const md = [
      "![external diagram](https://evil.example/p.png)",
      "![local diagram](./arch.png)",
    ].join("\n\n");

    const rendered = renderMarkdown(md);
    expect(rendered.html).not.toContain("<img");
    expect(rendered.html).toContain(
      '<a href="https://evil.example/p.png" rel="noopener noreferrer">[Image: external diagram]</a>',
    );
    expect(rendered.html).toContain('class="repo-ref"');
    expect(rendered.html).toContain("[Image: local diagram]");
  });

  it("generates unique heading IDs and wraps tables in scrollable containers", () => {
    const md = [
      "## Setup",
      "",
      "## Setup",
      "",
      "| Col A | Col B |",
      "| --- | --- |",
      "| 1 | 2 |",
    ].join("\n");

    const rendered = renderMarkdown(md);
    expect(rendered.headings).toEqual([
      { depth: 2, id: "setup", text: "Setup" },
      { depth: 2, id: "setup-1", text: "Setup" },
    ]);
    expect(rendered.html).toContain('<h2 id="setup">Setup</h2>');
    expect(rendered.html).toContain('<h2 id="setup-1">Setup</h2>');
    expect(rendered.html).toContain('<div class="table-scroll" tabindex="0" role="region"');
  });

  it("supports custom link resolution for internal docs and repo file refs", () => {
    const md = "Read [MCP](packages/mcp/README.md) and [ADR](docs/adr/001-architecture.md).";
    const rendered = renderMarkdown(md, {
      resolveLink: (href) => {
        if (href === "packages/mcp/README.md") {
          return { kind: "href", href: "/docs/packages/mcp/", external: false };
        }
        return { kind: "repo-ref", pathLabel: href };
      },
    });

    expect(rendered.html).toContain('<a href="/docs/packages/mcp/">MCP</a>');
    expect(rendered.html).toContain('class="repo-ref"');
    expect(rendered.html).not.toContain('href="docs/adr/001-architecture.md"');
  });

  it("sanitizes URLs and slugs predictably", () => {
    expect(sanitizeUrl("https://ucp.dev")).toBe("https://ucp.dev");
    expect(sanitizeUrl("#setup")).toBe("#setup");
    expect(sanitizeUrl("/docs/")).toBe("/docs/");
    expect(sanitizeUrl("//evil.example/x")).toBeNull();
    expect(sanitizeUrl("/\\evil.example/x")).toBeNull();
    expect(sanitizeUrl("\\\\evil.example/x")).toBeNull();
    expect(sanitizeUrl("\\/evil.example/x")).toBeNull();
    expect(sanitizeUrl("javascript:void(0)")).toBeNull();
    expect(sanitizeUrl("vbscript:msgbox(1)")).toBeNull();
    expect(slugifyHeading("1. Executive Summary & Objective")).toBe(
      "1-executive-summary-objective",
    );
    expect(escapeHtml(`"a" & <b'>`)).toBe("&quot;a&quot; &amp; &lt;b&#39;&gt;");
  });
});
