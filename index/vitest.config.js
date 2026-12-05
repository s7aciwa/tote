import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

// Core's network guard runs before every test file: fetch, TCP connects and DNS lookups
// throw, so nothing in the Index tests can reach the network (ADR-001 decision 10).
const networkGuard = fileURLToPath(
  new URL("../packages/core/test/setup/network-guard.ts", import.meta.url),
);

export default defineConfig({
  test: { setupFiles: [networkGuard] },
});
