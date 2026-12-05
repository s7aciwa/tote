import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // dist-text.test.ts and base-path.test.ts both invoke `astro build` in `site/`;
    // serializing test files avoids concurrent writes to `.astro/` and Vite's cache.
    fileParallelism: false,
  },
});
