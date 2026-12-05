#!/usr/bin/env node
// Runs tote-mcp from TypeScript source with Node's built-in type stripping (Node >= 22.18).
// Workspace sources import each other as "./x.js" (nodenext style) while the files on disk
// are "./x.ts", so this resolve hook retries a missing relative ".js" import as ".ts".
// Replaced by a build to dist/ when the packages get one (ADR-001 decision 2).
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
