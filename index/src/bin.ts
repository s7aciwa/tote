/**
 * Process entry of the Index CLI. bin/index.js imports this file. Loads the repo root .env
 * (gitignored) when it exists, so OPENROUTER_API_KEY reaches a paid run; nothing from it is
 * printed.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { main } from "./cli.js";
import { INDEX_ROOT } from "./data.js";

const envFile = join(INDEX_ROOT, "..", ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

process.exitCode = await main(
  process.argv.slice(2),
  { stdout: process.stdout, stderr: process.stderr },
  INDEX_ROOT,
  { env: process.env },
);
