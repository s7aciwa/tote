import { describe, expect, it } from "vitest";
import { loadDocPages, loadMethodology } from "../src/lib/docs";
import { renderMarkdown } from "../src/lib/markdown";
import { linkFirstShopifyHtml } from "../src/lib/rehype-shopify";

describe("rehypeLinkFirstShopify", () => {
  it("links only the first standalone Shopify mention outside code and links", () => {
    const html = [
      "<p>Use <code>SHOPIFY_CLIENT_ID</code> and <code>myshopify.com</code>.</p>",
      '<p>Read <a href="https://www.shopify.com/legal/api-terms">Shopify API Terms</a> first.</p>',
      "<p>Built for Shopify's UCP catalog. Another Shopify mention stays plain text.</p>",
    ].join("");

    const out = linkFirstShopifyHtml(html, { fragment: true });
    expect(out).toContain("<code>SHOPIFY_CLIENT_ID</code>");
    expect(out).toContain("<code>myshopify.com</code>");
    expect(out).toContain(
      '<a href="https://www.shopify.com/legal/api-terms">Shopify API Terms</a>',
    );
    expect(out).toContain(
      '<a href="https://www.shopify.com" rel="noopener noreferrer">Shopify</a>\'s UCP catalog. Another Shopify mention stays plain text.',
    );

    const directLinks = out.match(/href="https:\/\/www\.shopify\.com"/g) ?? [];
    expect(directLinks).toHaveLength(1);
  });

  it("does not add a second link when an earlier direct link to shopify.com exists", () => {
    const html =
      '<p>Works with <a href="https://www.shopify.com">Shopify</a>. Second Shopify mention.</p>';
    const out = linkFirstShopifyHtml(html, { fragment: true });
    const directLinks = out.match(/href="https:\/\/www\.shopify\.com"/g) ?? [];
    expect(directLinks).toHaveLength(1);
    expect(out).toContain("Second Shopify mention.");
  });

  it("skips substrings, preformatted blocks, and scripts", () => {
    const html =
      "<pre>Shopify in pre</pre><script>const s = 'Shopify';</script><p>Host example.myshopify.com has no brand word.</p>";
    const out = linkFirstShopifyHtml(html, { fragment: true });
    expect(out).not.toContain('href="https://www.shopify.com"');
  });

  it("links the first Shopify mention in rendered Markdown docs and methodology", () => {
    const rendered = renderMarkdown("Runs on Shopify UCP and queries Shopify stores.");
    expect(rendered.html).toContain(
      'Runs on <a href="https://www.shopify.com" rel="noopener noreferrer">Shopify</a> UCP and queries Shopify stores.',
    );

    const docs = loadDocPages();
    const overview = docs.find((d) => d.slug === "overview");
    expect(overview?.html).toContain(
      '<a href="https://www.shopify.com" rel="noopener noreferrer">Shopify</a>',
    );

    const cliDoc = docs.find((d) => d.slug === "packages/cli");
    expect(cliDoc?.html).toContain(
      '<a href="https://www.shopify.com" rel="noopener noreferrer">Shopify</a>',
    );

    const methodology = loadMethodology();
    expect(methodology.html).toContain(
      '<a href="https://www.shopify.com" rel="noopener noreferrer">Shopify</a>',
    );
  });
});
