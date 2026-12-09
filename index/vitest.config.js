import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

// Core's network guard runs before every test file: fetch, TCP connects and DNS lookups
// throw, so nothing in the Index tests can reach the network (ADR-001 decision 10).
const networkGuard = fileURLToPath(
  new URL("../packages/core/test/setup/network-guard.ts", import.meta.url),
);

// The v1 suite checks 50 tasks against a 541-variant catalog; on a shared CI runner one
// test takes about 6 s, past vitest's 5 s default.
export default defineConfig({
  test: { setupFiles: [networkGuard], testTimeout: 30_000 },
});
