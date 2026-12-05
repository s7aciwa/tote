#!/usr/bin/env node
/**
 * Process entry of `tote-mcp`: loads .env, starts the server with the real process streams
 * and closes it on SIGINT or SIGTERM. bin/tote-mcp.js imports this file from source; the
 * published package runs the built dist/bin.js directly.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { runMcp } from "./main.js";

/**
 * The repo root, three levels above this file (packages/mcp/src), when it runs from the
 * TypeScript source in a checkout. The published package runs the built dist/bin.js and
 * reads only the current directory, so it never loads the .env of an unrelated folder.
 */
const REPO_ROOT = import.meta.filename.endsWith(".ts")
  ? resolve(import.meta.dirname, "../../..")
  : undefined;

/**
 * Loads .env from the current directory, then from the repo root, as `tote` does.
 * process.loadEnvFile never overwrites a variable that is already set.
 */
function loadEnv(): void {
  for (const dir of new Set([process.cwd(), REPO_ROOT ?? process.cwd()])) {
    const file = join(dir, ".env");
    if (existsSync(file)) process.loadEnvFile(file);
  }
}

loadEnv();
const run = await runMcp(process.argv.slice(2), {
  env: process.env,
  stdout: process.stdout,
  stderr: process.stderr,
});
if (run.kind === "exit") {
  process.exitCode = run.code;
} else {
  const stop = (): void => {
    run.handle.close().finally(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
