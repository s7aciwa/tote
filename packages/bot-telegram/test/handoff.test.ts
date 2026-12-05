import { describe, expect, it } from "vitest";
import { createHandoffVault } from "@tote/core";
import { fakeContinueUrl, fakeShopDomain } from "@tote/core/testing";
import {
  ALREADY_SHOWN,
  CHECKOUT_BUTTON_LABEL,
  CHECKOUT_WARNING,
  createTelegramBot,
  LINK_GONE,
  type OwnerRuntime,
} from "../src/index.js";
import {
  callbackData,
  callbackUpdate,
  captureLog,
  CONTINUE_URL,
  fakeTransport,
  OWNER_CHAT,
  sentTexts,
  STRANGER_CHAT,
  TEST_BOT_INFO,
  textUpdate,
  TOKEN,
  type ApiCall,
} from "./helpers.js";

const shop = fakeShopDomain("example-running.myshopify.com");

describe("checkout link button", () => {
  it("sends the link once, only after the tap, and never writes it to the log", async () => {
    const vault = createHandoffVault();
    const ref = vault.put(fakeContinueUrl(CONTINUE_URL), shop, "checkout");
    const captured = captureLog();
    let reveals = 0;
    const runtime: OwnerRuntime = {
      run: () =>
        Promise.resolve({
          text: "example-running.myshopify.com: checkout ready, finish at the merchant.",
          handoffs: [{ ref, shop, kind: "ready" }],
        }),
      reveal(next) {
        reveals += 1;
        return vault.resolve(next)?.reveal();
      },
    };
    const calls: ApiCall[] = [];
    const bot = createTelegramBot({
      token: TOKEN,
      ownerChatId: OWNER_CHAT,
      runtime,
      log: captured.log,
      fetch: fakeTransport(calls),
      botInfo: TEST_BOT_INFO,
    });
    const owner = Number(OWNER_CHAT);

    await bot.handleUpdate(textUpdate(1, owner, "trail shoes size 10 under 100.00 USD"));
    const ids = callbackData(calls);
    expect(ids).toHaveLength(1);
    const id = ids[0] ?? "";
    expect(id.length).toBeLessThanOrEqual(64);
    expect(id).not.toContain("https://");
    expect(id).not.toContain(ref);
    expect(CONTINUE_URL).not.toContain(id);

    const first = sentTexts(calls);
    expect(first).toHaveLength(1);
    expect(first[0]).not.toContain(CONTINUE_URL);
    expect(first[0]).toContain("checkout ready");
    const markup = calls[0]?.payload;
    expect(JSON.stringify(markup)).toContain(CHECKOUT_BUTTON_LABEL);
    expect(JSON.stringify(calls)).not.toContain(CONTINUE_URL);

    await bot.handleUpdate(callbackUpdate(2, owner, id));
    const afterTap = sentTexts(calls);
    expect(afterTap).toHaveLength(2);
    expect(afterTap[1]).toBe(`${CHECKOUT_WARNING}\n${CONTINUE_URL}`);
    expect(reveals).toBe(1);
    const logged = captured.text();
    expect(logged).not.toContain(CONTINUE_URL);
    expect(logged).not.toContain(TOKEN);

    await bot.handleUpdate(callbackUpdate(3, owner, id));
    expect(sentTexts(calls)[2]).toBe(ALREADY_SHOWN);
    expect(sentTexts(calls).filter((text) => text.includes(CONTINUE_URL))).toHaveLength(1);
    expect(reveals).toBe(1);
    expect(captured.text()).not.toContain(CONTINUE_URL);

    const beforeStranger = calls.length;
    await bot.handleUpdate(callbackUpdate(4, Number(STRANGER_CHAT), id));
    expect(calls).toHaveLength(beforeStranger);
    expect(captured.text()).not.toContain(CONTINUE_URL);
  });

  it("does not send a link when the vault no longer resolves the ref", async () => {
    const vault = createHandoffVault();
    const ref = vault.put(fakeContinueUrl(CONTINUE_URL), shop, "cart");
    const runtime: OwnerRuntime = {
      run: () =>
        Promise.resolve({
          text: "cart ready",
          handoffs: [{ ref, shop, kind: "cart" }],
        }),
      reveal: () => undefined,
    };
    const calls: ApiCall[] = [];
    const bot = createTelegramBot({
      token: TOKEN,
      ownerChatId: OWNER_CHAT,
      runtime,
      log: {
        write() {
          return undefined;
        },
      },
      fetch: fakeTransport(calls),
      botInfo: TEST_BOT_INFO,
    });
    await bot.handleUpdate(textUpdate(1, Number(OWNER_CHAT), "one hat"));
    const id = callbackData(calls)[0] ?? "";
    await bot.handleUpdate(callbackUpdate(2, Number(OWNER_CHAT), id));
    expect(sentTexts(calls)[1]).toBe(LINK_GONE);
    expect(JSON.stringify(calls)).not.toContain(CONTINUE_URL);
  });
});
