import type { Element, ElementContent, Root, RootContent, Text } from "hast";
import rehypeParse from "rehype-parse";
import rehypeStringify from "rehype-stringify";
import { unified, type Plugin } from "unified";
import { SITE_CONFIG } from "../config/site";

export interface RehypeLinkFirstShopifyOptions {
  readonly shopifyUrl?: string;
}

const SKIP_TAGS: ReadonlySet<string> = new Set([
  "a",
  "code",
  "pre",
  "script",
  "style",
  "head",
  "title",
  "kbd",
  "samp",
  "noscript",
  "textarea",
]);

const SHOPIFY_WORD_RE = /\bShopify\b/;

function getPlainText(node: Element | RootContent): string {
  if (node.type === "text") {
    return node.value;
  }
  if (node.type === "element") {
    return node.children.map((child) => getPlainText(child)).join("");
  }
  return "";
}

function isDirectShopifyAnchor(node: Element, shopifyUrl: string): boolean {
  if (node.tagName.toLowerCase() !== "a") {
    return false;
  }
  const href = node.properties["href"];
  if (typeof href !== "string") {
    return false;
  }
  const normalizedHref = href.replace(/\/$/, "");
  const normalizedTarget = shopifyUrl.replace(/\/$/, "");
  return normalizedHref === normalizedTarget && SHOPIFY_WORD_RE.test(getPlainText(node));
}

function createShopifyLinkNode(shopifyUrl: string): Element {
  return {
    type: "element",
    tagName: "a",
    properties: {
      href: shopifyUrl,
      rel: ["noopener", "noreferrer"],
    },
    children: [{ type: "text", value: "Shopify" }],
  };
}

function splitFirstShopifyText(node: Text, shopifyUrl: string): ElementContent[] | undefined {
  const match = SHOPIFY_WORD_RE.exec(node.value);
  if (!match) {
    return undefined;
  }
  const start = match.index;
  const end = start + match[0].length;
  const before = node.value.slice(0, start);
  const after = node.value.slice(end);
  const replacement: ElementContent[] = [];

  if (before.length > 0) {
    replacement.push({ type: "text", value: before });
  }
  replacement.push(createShopifyLinkNode(shopifyUrl));
  if (after.length > 0) {
    replacement.push({ type: "text", value: after });
  }
  return replacement;
}

function walkChildren(
  children: Array<RootContent | ElementContent>,
  shopifyUrl: string,
  state: { linked: boolean },
): void {
  for (let i = 0; i < children.length && !state.linked; i += 1) {
    const child = children[i];
    if (!child) {
      continue;
    }

    if (child.type === "text") {
      const replacement = splitFirstShopifyText(child, shopifyUrl);
      if (replacement) {
        children.splice(i, 1, ...replacement);
        state.linked = true;
        return;
      }
      continue;
    }

    if (child.type === "element") {
      const tag = child.tagName.toLowerCase();
      if (isDirectShopifyAnchor(child, shopifyUrl)) {
        state.linked = true;
        return;
      }
      if (SKIP_TAGS.has(tag)) {
        continue;
      }
      walkChildren(child.children, shopifyUrl, state);
    }
  }
}

/**
 * Rehype plugin that links the first standalone "Shopify" text mention in an HTML tree
 * (outside code blocks, preformatted text, scripts, styles, and existing links) directly
 * to https://www.shopify.com.
 */
export const rehypeLinkFirstShopify: Plugin<[RehypeLinkFirstShopifyOptions?], Root> = (
  options = {},
) => {
  const shopifyUrl = options.shopifyUrl ?? SITE_CONFIG.shopifyUrl;
  return (tree: Root): void => {
    const state = { linked: false };
    walkChildren(tree.children, shopifyUrl, state);
  };
};

/**
 * Runs `rehypeLinkFirstShopify` over an HTML fragment or document string.
 */
export function linkFirstShopifyHtml(
  html: string,
  options?: { readonly shopifyUrl?: string; readonly fragment?: boolean },
): string {
  const fragment = options?.fragment ?? true;
  const shopifyUrl = options?.shopifyUrl ?? SITE_CONFIG.shopifyUrl;
  const processor = unified()
    .use(rehypeParse, { fragment })
    .use(rehypeLinkFirstShopify, { shopifyUrl })
    .use(rehypeStringify);
  return String(processor.processSync(html));
}
