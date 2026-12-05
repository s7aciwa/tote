import { describe, expect, it } from "vitest";
import { readBotConfig } from "../src/index.js";
import { OWNER_CHAT, ownerEnv, SHOPIFY_SECRET, TOKEN } from "./helpers.js";

describe("readBotConfig", () => {
  it("reads the ask variables plus the token and the chat id", () => {
    const config = readBotConfig(ownerEnv({ TOTE_SHIPS_TO: "pl" }));
    expect(config.ok).toBe(true);
    if (!config.ok) return;
    expect(config.value.auth.tier).toBe("token");
    expect(config.value.modelId).toBe("fake:scripted");
    expect(config.value.chatId).toBe(OWNER_CHAT);
    expect(config.value.shipTo).toBe("PL");
    expect(config.value.token.reveal()).toBe(TOKEN);
    expect(JSON.stringify(config.value.token)).toBe('"[redacted]"');
  });

  it("treats a whitespace token as unset and does not echo it", () => {
    const config = readBotConfig(ownerEnv({ TELEGRAM_BOT_TOKEN: "   " }));
    expect(config.ok).toBe(false);
    if (config.ok) return;
    expect(config.error.message).toContain("TELEGRAM_BOT_TOKEN");
    expect(config.error.message).not.toContain(TOKEN);
  });

  it("refuses one Shopify credential without the other", () => {
    const config = readBotConfig(ownerEnv({ SHOPIFY_CLIENT_SECRET: undefined }));
    expect(config.ok).toBe(false);
    if (config.ok) return;
    expect(config.error.message).toContain("SHOPIFY_CLIENT_SECRET");
    expect(config.error.message).not.toContain(SHOPIFY_SECRET);
    expect(config.error.hint).not.toContain(TOKEN);
  });

  it("refuses a chat id that is not digits and does not echo it", () => {
    const config = readBotConfig(ownerEnv({ TELEGRAM_CHAT_ID: "chat-not-a-number" }));
    expect(config.ok).toBe(false);
    if (config.ok) return;
    expect(config.error.message).toContain("TELEGRAM_CHAT_ID");
    expect(`${config.error.message} ${config.error.hint}`).not.toContain("chat-not-a-number");
    expect(`${config.error.message} ${config.error.hint}`).not.toContain(TOKEN);
  });

  it("requires the buyer IP at the Token tier and does not echo a private address", () => {
    const config = readBotConfig(ownerEnv({ TOTE_BUYER_IP: "127.0.0.1" }));
    expect(config.ok).toBe(false);
    if (config.ok) return;
    expect(config.error.message).toContain("TOTE_BUYER_IP");
    expect(config.error.message).not.toContain("127.0.0.1");
  });
});
