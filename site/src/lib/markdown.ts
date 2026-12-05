import { Marked, type RendererObject, type Tokens } from "marked";
import { linkFirstShopifyHtml } from "./rehype-shopify";

export interface TocHeading {
  readonly depth: number;
  readonly id: string;
  readonly text: string;
}

export type ResolvedLink =
  | { readonly kind: "href"; readonly href: string; readonly external: boolean }
  | { readonly kind: "repo-ref"; readonly pathLabel: string };

export interface RenderMarkdownOptions {
  /** Removes the leading H1 from rendered HTML and returns it as `title`. */
  readonly stripFirstH1?: boolean;
  /** Optional resolver for relative or repo links. */
  readonly resolveLink?: (href: string) => ResolvedLink;
  /** Links the first plain-text "Shopify" mention to https://www.shopify.com (default true). */
  readonly linkFirstShopify?: boolean;
}

export interface RenderedMarkdown {
  readonly title: string;
  readonly html: string;
  readonly headings: readonly TocHeading[];
}

/**
 * Escapes HTML special characters so untrusted or raw text cannot inject markup.
 */
export function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Converts a heading string to a GitHub-compatible URL anchor slug.
 */
export function slugifyHeading(text: string): string {
  const normalized = text
    .toLowerCase()
    .trim()
    .replace(/[`*_~()[\]{}.,:;!?/\\'"<>+=|@#$%^&]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized.length > 0 ? normalized : "section";
}

/**
 * Validates a URL against an allowlist of safe schemes and relative paths.
 * Returns null for protocol-relative URLs (`//...`, `/\...`, `\\...`, `\/...`)
 * and dangerous schemes such as javascript:, data:, or vbscript:.
 */
export function sanitizeUrl(href: string): string | null {
  const trimmed = href.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const compact = trimmed.replace(/\s+/g, "");
  if (/^[/\\]{2}/.test(compact)) {
    return null;
  }
  if (trimmed.startsWith("#") || trimmed.startsWith("/")) {
    return trimmed;
  }
  const colonIdx = compact.indexOf(":");
  if (colonIdx === -1) {
    return trimmed;
  }
  const scheme = compact.slice(0, colonIdx).toLowerCase();
  if (scheme === "https" || scheme === "http" || scheme === "mailto") {
    return trimmed;
  }
  return null;
}

function isExternalUrl(href: string): boolean {
  return href.startsWith("https://") || href.startsWith("http://");
}

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/~+([^~]+)~+/g, "$1")
    .trim();
}

function renderAlignAttr(align: "center" | "left" | "right" | null): string {
  if (align === "left" || align === "right" || align === "center") {
    return ` style="text-align:${align}"`;
  }
  return "";
}

/**
 * Renders Markdown to safe static HTML with heading IDs, scrollable tables,
 * escaped raw HTML, blocked external images, optional relative link rewriting,
 * and a rehype pass that links the first "Shopify" mention to https://www.shopify.com.
 */
export function renderMarkdown(
  markdown: string,
  options: RenderMarkdownOptions = {},
): RenderedMarkdown {
  const headings: TocHeading[] = [];
  const slugCounts = new Map<string, number>();
  const stripFirstH1 = options.stripFirstH1 ?? false;
  const resolveLink = options.resolveLink;
  const shouldLinkFirstShopify = options.linkFirstShopify ?? true;

  let firstH1Title = "";
  let strippedH1 = false;

  const uniqueSlug = (text: string): string => {
    const base = slugifyHeading(text);
    const count = slugCounts.get(base) ?? 0;
    slugCounts.set(base, count + 1);
    return count === 0 ? base : `${base}-${String(count)}`;
  };

  const renderer: RendererObject = {
    html({ text }: Tokens.HTML | Tokens.Tag): string {
      return escapeHtml(text);
    },

    heading({ tokens, depth, text }: Tokens.Heading): string {
      const plain = stripInlineMarkdown(text);
      if (depth === 1 && firstH1Title.length === 0) {
        firstH1Title = plain;
        if (stripFirstH1 && !strippedH1) {
          strippedH1 = true;
          return "";
        }
      }
      const id = uniqueSlug(plain);
      headings.push({ depth, id, text: plain });
      const inner = this.parser.parseInline(tokens);
      return `<h${String(depth)} id="${escapeHtml(id)}">${inner}</h${String(depth)}>\n`;
    },

    code({ text, lang }: Tokens.Code): string {
      const safeLang = (lang ?? "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
      const classAttr = safeLang.length > 0 ? ` class="language-${safeLang}"` : "";
      return `<pre tabindex="0"><code${classAttr}>${escapeHtml(text)}</code></pre>\n`;
    },

    table(token: Tokens.Table): string {
      const headerCells = token.header
        .map((cell, colIndex) => {
          const align = token.align[colIndex] ?? null;
          const inner = this.parser.parseInline(cell.tokens);
          return `<th scope="col"${renderAlignAttr(align)}>${inner}</th>`;
        })
        .join("");
      const head = `<thead><tr>${headerCells}</tr></thead>`;

      const bodyRows = token.rows
        .map((row) => {
          const cells = row
            .map((cell, colIndex) => {
              const align = token.align[colIndex] ?? null;
              const inner = this.parser.parseInline(cell.tokens);
              return `<td${renderAlignAttr(align)}>${inner}</td>`;
            })
            .join("");
          return `<tr>${cells}</tr>`;
        })
        .join("");
      const body = bodyRows.length > 0 ? `<tbody>${bodyRows}</tbody>` : "";

      return `<div class="table-scroll" tabindex="0" role="region" aria-label="Scrollable data table"><table>${head}${body}</table></div>\n`;
    },

    link({ href, title, tokens }: Tokens.Link): string {
      const inner = this.parser.parseInline(tokens);
      const safeHref = sanitizeUrl(href);
      if (safeHref === null) {
        return inner;
      }

      const resolved: ResolvedLink = resolveLink
        ? resolveLink(safeHref)
        : { kind: "href", href: safeHref, external: isExternalUrl(safeHref) };

      if (resolved.kind === "repo-ref") {
        return `<span class="repo-ref" title="Repository file: ${escapeHtml(resolved.pathLabel)}">${inner}</span>`;
      }

      const titleAttr =
        typeof title === "string" && title.length > 0 ? ` title="${escapeHtml(title)}"` : "";
      const relAttr = resolved.external ? ' rel="noopener noreferrer"' : "";
      return `<a href="${escapeHtml(resolved.href)}"${titleAttr}${relAttr}>${inner}</a>`;
    },

    image({ href, title, text }: Tokens.Image): string {
      const safeHref = sanitizeUrl(href);
      const altLabel = text.trim().length > 0 ? text.trim() : "image";
      if (safeHref === null) {
        return escapeHtml(altLabel);
      }
      // Never emit external <img> tags (zero third-party requests on page load).
      if (isExternalUrl(safeHref)) {
        const titleAttr =
          typeof title === "string" && title.length > 0 ? ` title="${escapeHtml(title)}"` : "";
        return `<a href="${escapeHtml(safeHref)}"${titleAttr} rel="noopener noreferrer">[Image: ${escapeHtml(altLabel)}]</a>`;
      }
      // Repo-relative images are not bundled into static dist/; render a non-broken reference.
      return `<span class="repo-ref" title="Repository image: ${escapeHtml(safeHref)}">[Image: ${escapeHtml(altLabel)}]</span>`;
    },
  };

  const instance = new Marked({ gfm: true, breaks: false });
  instance.use({ renderer });
  const rawHtml = instance.parse(markdown, { async: false });
  const html = shouldLinkFirstShopify ? linkFirstShopifyHtml(rawHtml, { fragment: true }) : rawHtml;

  return {
    title: firstH1Title,
    html,
    headings,
  };
}
