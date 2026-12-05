import { defineConfig } from "vitest/config";

// The network guard runs before every test file (ADR-001 decision 10).
export default defineConfig({
  test: { setupFiles: ["./test/setup/network-guard.ts"] },
});
