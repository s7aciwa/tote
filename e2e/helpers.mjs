// Child-process helpers for the e2e suite: the real CLI and tote-mcp binaries, run with
// e2e/preload.mjs so every outside call goes to the fake server on 127.0.0.1.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { SENTINEL } from "./fake-server.mjs";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const PRELOAD = join(ROOT, "e2e", "preload.mjs");
export const CLI_BIN = join(ROOT, "packages", "cli", "bin", "tote.js");
export const MCP_BIN = join(ROOT, "packages", "mcp", "bin", "tote-mcp.js");

/** Test values only. Each secret contains SENTINEL so output scans catch it. */
export const BUYER_IP = "8.8.4.4";
export const CLIENT_SECRET = `client-secret-${SENTINEL}`;
export const OPENROUTER_KEY = `sk-or-v1-${SENTINEL}`;

/**
 * The child environment: only what Tote needs, every variable set explicitly, so a .env at
 * the repo root (loadEnvFile never overwrites a set variable) cannot add real values.
 * PATH and HOME come from the parent; nothing else does.
 */
export function childEnv(port, extra = {}) {
  return {
    PATH: process.env.PATH ?? "",
    HOME: mkdtempSync(join(tmpdir(), "tote-e2e-home-")),
    TOTE_E2E_FAKE_PORT: String(port),
    TOTE_AGENT_PROFILE_URL: "https://example.invalid/tote/agent-profile.json",
    SHOPIFY_CLIENT_ID: "e2e-client-id",
    SHOPIFY_CLIENT_SECRET: CLIENT_SECRET,
    TOTE_BUYER_IP: BUYER_IP,
    TOTE_MODEL: "openrouter:e2e/scripted",
    OPENROUTER_API_KEY: OPENROUTER_KEY,
    TOTE_SHIPS_TO: "",
    ANTHROPIC_API_KEY: "",
    OPENAI_API_KEY: "",
    GOOGLE_API_KEY: "",
    ...extra,
  };
}

/** Runs `tote <args>` to completion in a fresh temp directory. */
export function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", PRELOAD, CLI_BIN, ...args], {
      cwd: mkdtempSync(join(tmpdir(), "tote-e2e-cwd-")),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
