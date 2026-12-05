/**
 * Process entry of `tote-bot`: loads .env, checks configuration, and long-polls Telegram.
 * bin/tote-bot.js imports this file. There is no listening port.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createUcpClient } from "@tote/core";
import { createTelegramBot } from "./bot.js";
import { readBotConfig } from "./config.js";
import type { Writer } from "./io.js";
import { MODEL_PROVIDERS, selectModel } from "./models.js";
import { createOwnerRuntime } from "./run.js";

/** The repo root, three levels above this file (packages/bot-telegram/src). */
const REPO_ROOT = resolve(import.meta.dirname, "../../..");

/**
 * Loads .env from the current directory, then from the repo root. process.loadEnvFile
 * never overwrites a variable that is already set, so the shell wins over the current
 * directory, and the current directory wins over the repo root.
 */
function loadEnv(): void {
  for (const dir of new Set([process.cwd(), REPO_ROOT])) {
    const file = join(dir, ".env");
    if (existsSync(file)) process.loadEnvFile(file);
  }
}

const stderr: Writer = {
  write(text) {
    process.stderr.write(text);
  },
};

function fail(message: string, hint: string): void {
  stderr.write(`tote-bot: ${message} Hint: ${hint}\n`);
  process.exitCode = 2;
}

loadEnv();
const config = readBotConfig(process.env);
if (!config.ok) {
  fail(config.error.message, config.error.hint);
} else {
  const model = selectModel(
    config.value.modelId,
    config.value.modelSource,
    MODEL_PROVIDERS,
    process.env,
  );
  if (!model.ok) {
    fail(model.error.message, model.error.hint);
  } else {
    const runtime = createOwnerRuntime(config.value, {
      env: process.env,
      log: stderr,
      createClient: createUcpClient,
      models: MODEL_PROVIDERS,
    });
    const stopped = new AbortController();
    const bot = createTelegramBot({
      token: config.value.token.reveal(),
      ownerChatId: config.value.chatId,
      runtime,
      log: stderr,
      signal: stopped.signal,
    });
    const stop = (): void => {
      stopped.abort();
      void bot.stop();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await bot.start({
      allowed_updates: ["message", "callback_query"],
      onStart: () => {
        stderr.write("tote-bot: long polling started.\n");
      },
    });
  }
}
