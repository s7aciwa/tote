// Source-level checks that lint cannot express (ADR-001 decision 8): only the envelope
// module reads UntrustedText, and continue_url is revealed in one place only, where it is
// put into the vault and registered for redaction.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "src");
const files = readdirSync(SRC).filter((name) => name.endsWith(".ts"));
const source = (name: string): string => readFileSync(join(SRC, name), "utf8");

describe("agent src surface", () => {
  it("only untrusted.ts reads UntrustedText", () => {
    const readers = files.filter((name) => source(name).includes("readUntrustedText"));
    expect(readers).toEqual(["untrusted.ts"]);
  });

  it("a continue_url is revealed in one place only (the handoff helper in tools.ts)", () => {
    const revealing = files.filter((name) => source(name).includes(".reveal()"));
    expect(revealing).toEqual(["tools.ts"]);
    expect(source("tools.ts").split(".reveal()")).toHaveLength(2);
  });

  it("no src file parses HTML or fetches", () => {
    for (const name of files) {
      expect(source(name)).not.toMatch(/\bfetch\(|DOMParser|innerHTML|node:http/);
    }
  });

  it("the network guard is loaded: a real fetch fails before any I/O (one guard source, core's)", async () => {
    await expect(fetch("https://example.invalid/")).rejects.toThrow(/Network access is blocked/);
  });
});
