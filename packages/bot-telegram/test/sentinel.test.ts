import { describe, expect, it } from "vitest";
import { createHandoffVault } from "@tote/core";
import { fakeContinueUrl, fakeShopDomain, fakeUcpClient } from "@tote/core/testing";
import {
  createTelegramBot,
  readBotConfig,
  type ModelRegistry,
  type OwnerRuntime,
} from "../src/index.js";
import { createOwnerRuntime } from "../src/run.js";
import {
  BUYER_IP,
  callbackData,
  callbackUpdate,
  captureLog,
  CONTINUE_URL,
  fakeTransport,
  OWNER_CHAT,
  PROVIDER_KEY,
  sentTexts,
  SHOPIFY_SECRET,
  STRANGER_TEXT,
  TEST_BOT_INFO,
  textUpdate,
  TOKEN,
  type ApiCall,
} from "./helpers.js";

const shop = fakeShopDomain("example-running.myshopify.com");

function absent(text: string): void {
  expect(text).not.toContain(TOKEN);
  expect(text).not.toContain(PROVIDER_KEY);
  expect(text).not.toContain(BUYER_IP);
  expect(text).not.toContain(SHOPIFY_SECRET);
  expect(text).not.toContain(CONTINUE_URL);
}

describe("sentinel", () => {
  it("keeps the token, the key, the buyer IP and the continue_url out of the log", async () => {
    const env = readBotConfig({
      TOTE_AGENT_PROFILE_URL: "https://example.invalid/tote/agent-profile.json",
      TOTE_MODEL: "fake:scripted",
      TOTE_BUYER_IP: BUYER_IP,
      SHOPIFY_CLIENT_ID: "test-client-id",
      SHOPIFY_CLIENT_SECRET: SHOPIFY_SECRET,
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_CHAT_ID: OWNER_CHAT,
      ANTHROPIC_API_KEY: PROVIDER_KEY,
    });
    expect(env.ok).toBe(true);
    if (!env.ok) return;

    const vault = createHandoffVault();
    const ref = vault.put(fakeContinueUrl(CONTINUE_URL), shop, "checkout");
    const prompts: string[] = [];
    const runtime: OwnerRuntime = {
      run(prompt) {
        prompts.push(prompt);
        return Promise.resolve({
          text: "Trail Runner Pro: satisfies. Tap Show checkout link.",
          handoffs: [{ ref, shop, kind: "ready" }],
        });
      },
      reveal: (next) => vault.resolve(next)?.reveal(),
    };
    const captured = captureLog();
    const calls: ApiCall[] = [];
    const bot = createTelegramBot({
      token: env.value.token.reveal(),
      ownerChatId: env.value.chatId,
      runtime,
      log: captured.log,
      fetch: fakeTransport(calls),
      botInfo: TEST_BOT_INFO,
    });
    const owner = Number(OWNER_CHAT);
    const request = "trail shoes in size 10 under 100.00 USD";

    await bot.handleUpdate(textUpdate(1, owner, request));
    await bot.handleUpdate(textUpdate(2, 777001, STRANGER_TEXT));
    const id = callbackData(calls)[0] ?? "";
    await bot.handleUpdate(callbackUpdate(3, owner, id));
    await bot.handleUpdate(callbackUpdate(4, owner, id));

    expect(prompts).toEqual([request]);
    expect(prompts[0]).not.toContain(CONTINUE_URL);
    absent(captured.text());
    expect(captured.text()).not.toContain(STRANGER_TEXT);
    expect(captured.text()).not.toContain(request);

    const texts = sentTexts(calls);
    const withUrl = texts.filter((text) => text.includes(CONTINUE_URL));
    expect(withUrl).toEqual([
      `This link opens the merchant checkout. Tote never pays.\n${CONTINUE_URL}`,
    ]);
    const payloadBlob = JSON.stringify(calls);
    const occurrences = payloadBlob.split(CONTINUE_URL).length - 1;
    expect(occurrences).toBe(1);
    expect(payloadBlob).not.toContain(TOKEN);
    expect(payloadBlob).not.toContain(PROVIDER_KEY);
    expect(payloadBlob).not.toContain(BUYER_IP);
    expect(payloadBlob).not.toContain(SHOPIFY_SECRET);
    expect(payloadBlob).not.toContain(STRANGER_TEXT);
  });

  it("does not log those values when the real loop runs", async () => {
    const raw = {
      TOTE_AGENT_PROFILE_URL: "https://example.invalid/tote/agent-profile.json",
      TOTE_MODEL: "fake:scripted",
      TOTE_BUYER_IP: BUYER_IP,
      SHOPIFY_CLIENT_ID: "test-client-id",
      SHOPIFY_CLIENT_SECRET: SHOPIFY_SECRET,
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_CHAT_ID: OWNER_CHAT,
      ANTHROPIC_API_KEY: PROVIDER_KEY,
    };
    const config = readBotConfig(raw);
    expect(config.ok).toBe(true);
    if (!config.ok) return;
    const registry: ModelRegistry = new Map([
      [
        "fake",
        () => ({
          ok: true as const,
          value: {
            id: "fake:scripted",
            trainingOptOut: "sent" as const,
            step() {
              return Promise.resolve({
                type: "final" as const,
                text: "No offer met every constraint.",
                usage: { inputTokens: 3, outputTokens: 3 },
              });
            },
          },
        }),
      ],
    ]);
    const captured = captureLog();
    const runtime = createOwnerRuntime(config.value, {
      env: raw,
      log: captured.log,
      createClient: () => fakeUcpClient({}),
      models: registry,
    });
    const turn = await runtime.run("linen shirts under 30.00 EUR");
    expect(turn.text).toContain("No offer met every constraint.");
    expect(turn.handoffs).toHaveLength(0);
    absent(captured.text());
    expect(captured.text()).not.toContain("linen shirts");
  });
});
