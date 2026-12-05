import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { field, listFixtures, loadFixture } from "./helpers.js";

const FIXTURES = join(import.meta.dirname, "fixtures");
const ALLOWED_DOC_HOSTS = ["https://shopify.dev/docs/agents/"];

/** Problems the scanner finds in one fixture's raw text and parsed JSON (ADR-001 decision 10). */
function scanFixture(raw: string, parsed: unknown): string[] {
  const problems: string[] = [];
  for (const match of raw.matchAll(/"continue_url"\s*:\s*"([^"]*)"/g)) {
    if (!(match[1] ?? "").startsWith("https://example.invalid/"))
      problems.push("continue_url host");
  }
  if (/"authorization"\s*:/i.test(raw)) problems.push("Authorization header");
  if (/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(raw)) problems.push("IPv4 address");
  if (/(?<![\w:/])(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{0,4}(?![\w])/i.test(raw) || /"::1?"/.test(raw)) {
    problems.push("IPv6 address");
  }
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(raw)) problems.push("email address");
  const withoutKnownNumbers = raw
    .replace(/\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z)?\b/g, "")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/gid:\/\/[\w/]+/g, "")
    .replace(/"(?:amount|count|total_count|value)"\s*:\s*\d+/g, "");
  if (/\+?\d[\d\s().-]{8,}\d/.test(withoutKnownNumbers)) {
    problems.push("phone number");
  }
  for (const match of raw.matchAll(/[?&]key=([^&"\s]*)/g)) {
    if (match[1] !== "redacted") problems.push("checkout key");
  }
  if (/eyJ[\w-]+\.eyJ[\w-]+\.[\w-]*/.test(raw)) problems.push("JWT");
  if (/\b(?:shpat|shpss|shpca|shppa)_[0-9a-f]{8,}/.test(raw)) problems.push("Shopify token");
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(raw)) problems.push("private key");
  if (/"shopify-buyer-ip"/i.test(raw)) problems.push("buyer IP header");
  const source = field(parsed, "source");
  if (source === "recorded") {
    // index/config/endpoints.json does not exist yet (H-09), so no recorded shop is allowed.
    problems.push("recorded fixture without an endpoints.json shop");
  } else if (source === "live-shape") {
    // Key structure seen live, every value synthetic (T-04c). Must say so and when.
    const observed = field(parsed, "observed");
    const note = field(parsed, "note");
    if (typeof observed !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(observed)) {
      problems.push("live-shape fixture without an observed date");
    }
    if (typeof note !== "string" || !note.includes("synthetic")) {
      problems.push("live-shape fixture without a synthetic-values note");
    }
  } else if (source !== "docs") {
    problems.push("source is not docs, recorded or live-shape");
  }
  if (source === "docs") {
    const docUrl = field(parsed, "docUrl");
    if (
      typeof docUrl !== "string" ||
      !ALLOWED_DOC_HOSTS.some((prefix) => docUrl.startsWith(prefix))
    ) {
      problems.push("docs fixture without a shopify.dev docUrl");
    }
  }
  return problems;
}

describe("fixture scanner", () => {
  const files = listFixtures();

  it("finds the fixtures", () => {
    expect(files.length).toBeGreaterThanOrEqual(16);
  });

  it.each(files)("%s is clean", (name) => {
    const raw = readFileSync(join(FIXTURES, name), "utf8");
    expect(scanFixture(raw, loadFixture(name))).toEqual([]);
  });

  it("catches every forbidden pattern", () => {
    const docs = {
      source: "docs",
      docUrl: "https://shopify.dev/docs/agents/catalog/global-catalog",
    };
    const bad: [string, string][] = [
      ['{"continue_url":"https://shop.example/checkouts/1"}', "continue_url host"],
      ['{"headers":{"Authorization":"Bearer x"}}', "Authorization header"],
      ['{"ip":"203.0.113.7"}', "IPv4 address"],
      ['{"ip":"2001:db8::1"}', "IPv6 address"],
      ['{"email":"buyer@example.com"}', "email address"],
      ['{"phone":"+48 601 234 567"}', "phone number"],
      ['{"at":"2026-05-08T15:17:07Z","phone":"+1 415 555 0100"}', "phone number"],
      ['{"id":"gid://shopify/Checkout/abc123?key=xyz789"}', "checkout key"],
      ['{"t":"eyJhbGciOiJFUzI1NiJ9.eyJleHAiOjF9.c2ln"}', "JWT"],
      ['{"t":"shpat_0123456789abcdef"}', "Shopify token"],
    ];
    for (const [raw, problem] of bad) expect(scanFixture(raw, docs)).toContain(problem);
    expect(scanFixture('{"continue_url":"https://example.invalid/continue"}', docs)).toEqual([]);
    expect(
      scanFixture(
        '{"idempotency-key":"660e8400-e29b-41d4-a716-446655440001","at":"2026-05-08T15:17:07Z"}',
        docs,
      ),
    ).toEqual([]);
    expect(scanFixture('{"id":"gid://shopify/Checkout/abc123?key=redacted"}', docs)).toEqual([]);
    expect(scanFixture("{}", { source: "recorded" })).toContain(
      "recorded fixture without an endpoints.json shop",
    );
    expect(scanFixture("{}", { source: "made-up" })).toContain(
      "source is not docs, recorded or live-shape",
    );
    expect(scanFixture("{}", { source: "live-shape" })).toEqual([
      "live-shape fixture without an observed date",
      "live-shape fixture without a synthetic-values note",
    ]);
    expect(
      scanFixture("{}", { source: "live-shape", observed: "2026-11-20", note: "synthetic" }),
    ).toEqual([]);
  });
});
