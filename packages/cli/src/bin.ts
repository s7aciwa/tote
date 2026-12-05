#!/usr/bin/env node
/**
 * Process entry of `tote`: loads .env, runs the CLI with the real process streams and sets
 * the exit code. bin/tote.js imports this file from source; the published package runs the
 * built dist/bin.js directly.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseCommand } from "./args.js";
import { createRunCli } from "./main.js";

/**
 * The repo root, three levels above this file (packages/cli/src), when it runs from the
 * TypeScript source in a checkout. The published package runs the built dist/bin.js and
 * reads only the current directory, so it never loads the .env of an unrelated folder.
 */
const REPO_ROOT = import.meta.filename.endsWith(".ts")
  ? resolve(import.meta.dirname, "../../..")
  : undefined;

/**
 * Loads .env from the current directory, then from the repo root. process.loadEnvFile
 * never overwrites a variable that is already set, so the shell wins over the current
 * directory, and the current directory wins over the repo root.
 */
function loadEnv(): void {
  for (const dir of new Set([process.cwd(), REPO_ROOT ?? process.cwd()])) {
    const file = join(dir, ".env");
    if (existsSync(file)) process.loadEnvFile(file);
  }
}

/** Asks one question on stderr and reads one line from stdin. */
async function ask(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await terminal.question(question);
  } finally {
    terminal.close();
  }
}

loadEnv();
const interactive = process.stdin.isTTY && process.stderr.isTTY;
// Ctrl+C or SIGTERM stops `tote web` cleanly. Other commands keep the default handling.
const stop = new AbortController();
const command = parseCommand(process.argv.slice(2));
if (command.ok && command.value.kind === "web") {
  for (const name of ["SIGINT", "SIGTERM"] as const) {
    process.once(name, () => {
      stop.abort();
    });
  }
}
const run = createRunCli({
  env: process.env,
  stdout: process.stdout,
  stderr: process.stderr,
  stdoutIsTty: process.stdout.isTTY,
  stopSignal: stop.signal,
  ...(interactive ? { prompt: ask } : {}),
});
process.exitCode = await run(process.argv.slice(2));
