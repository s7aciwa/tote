import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vitest/config";

// Core's network guard runs before every test file in this package too: fetch, TCP
// connects and DNS lookups throw (ADR-001 decision 10).
const networkGuard = fileURLToPath(new URL("../core/test/setup/network-guard.ts", import.meta.url));

export default defineConfig({
  test: { setupFiles: [networkGuard] },
});
