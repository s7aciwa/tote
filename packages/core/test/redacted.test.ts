import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import type { Logger } from "../src/index.js";
import {
  createScrubbingLogger,
  createSecret,
  registerSecretValue,
  registerUrlSecret,
  scrubString,
  scrubValue,
} from "../src/redacted.js";

function capture(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const push = (message: string, fields?: Readonly<Record<string, unknown>>): void => {
    lines.push(JSON.stringify({ message, fields }));
  };
  return { logger: { debug: push, info: push, warn: push, error: push }, lines };
}

describe("secrets and the log scrubber (ADR-001 decision 7)", () => {
  it("never prints a secret", () => {
    const secret = createSecret("client-secret-value-123");
    expect(String(secret)).toBe("[redacted]");
    expect(JSON.stringify({ secret })).toBe('{"secret":"[redacted]"}');
    expect(inspect(secret)).toBe("[redacted]");
    expect(secret.reveal()).toBe("client-secret-value-123");
  });

  it("redacts each form a continue_url can take in merchant text, whole", () => {
    // Each case uses its own URL so that no other registered form masks the one under test.
    const forms: [string, (url: string) => string, string][] = [
      [
        "https://shop.example.com/checkouts/cn/form-path-0001?key=form-key-0001",
        (u) => u.split("?")[0] ?? u,
        "[redacted]",
      ],
      [
        "https://shop.example.com/checkouts/cn/form-enc-00002?key=form-key-0002",
        (u) => encodeURIComponent(u),
        "[redacted]",
      ],
      [
        "https://shop.example.com/checkouts/cn/form-html-0003?key=form-key-0003",
        (u) => u.replace("?", "&#63;"),
        "[redacted]",
      ],
      [
        "https://shop.example.com/checkouts/cn/form-hex-00004?key=form-key-0004",
        (u) => u.replace("?", "&#x3F;"),
        "[redacted]",
      ],
      [
        "https://shop.example.com/checkouts/cn/form-http-0005?key=form-key-0005",
        (u) => u.replace("https:", "http:").split("?")[0] ?? u,
        "http://shop.example.com/checkouts/cn/[redacted]",
      ],
      [
        "https://shop.example.com/checkouts/cn/form-qv-000006?key=form-key-0006",
        () => "key form-key-0006",
        "key [redacted]",
      ],
    ];
    for (const [url, variant, expected] of forms) {
      registerUrlSecret(url);
      expect(scrubString(variant(url))).toBe(expected);
    }
  });

  it("does not register short path segments or a bare origin", () => {
    registerUrlSecret("https://shop.example.com/");
    registerUrlSecret("https://shop.example.com/cart/c/short1?k=v");
    expect(scrubString("the cart page")).toBe("the cart page");
    expect(scrubString("id short1 here")).toBe("id short1 here");
  });

  it("redacts the longer of two overlapping registered values whole", () => {
    registerSecretValue("https://example.invalid/overlap");
    registerSecretValue("https://example.invalid/overlap/path-sentinel-55");
    const out = scrubValue({ text: "go to https://example.invalid/overlap/path-sentinel-55 now" });
    expect(JSON.stringify(out)).not.toContain("path-sentinel-55");
  });

  it("redacts registered values anywhere, sensitive keys and query strings", () => {
    registerSecretValue("tok_abcdef123456");
    const { logger, lines } = capture();
    const scrubbing = createScrubbingLogger(logger);
    scrubbing.info("sent tok_abcdef123456", {
      nested: { text: "Bearer tok_abcdef123456 here" },
      authorization: "Bearer x",
      continue_url: "https://shop.example/checkout",
      link: "https://shop.example/c/1?key=xyz789&token=1",
      secret: createSecret("signing-key-pem-body"),
    });
    const out = lines.join("\n");
    expect(out).not.toContain("tok_abcdef123456");
    expect(out).not.toContain("xyz789");
    expect(out).not.toContain("signing-key-pem-body");
    expect(out).not.toContain("shop.example/checkout");
    expect(out).toContain("https://shop.example/c/1?[redacted]");
  });

  it("leaves ordinary fields alone", () => {
    expect(scrubValue({ tool: "search_catalog", attempt: 2 })).toEqual({
      tool: "search_catalog",
      attempt: 2,
    });
  });
});
