#!/usr/bin/env node
// Runs the Index CLI from TypeScript source with Node's built-in type stripping
// (Node >= 22.18), like packages/cli/bin/tote.js: a resolve hook retries a missing relative
// ".js" import as ".ts".
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      const relativeJs = specifier.startsWith(".") && specifier.endsWith(".js");
      if (!relativeJs || error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    }
  },
});

await import("../src/bin.ts");
