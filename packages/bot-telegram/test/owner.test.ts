import { describe, expect, it } from "vitest";
import { createTelegramBot, type OwnerRuntime } from "../src/index.js";
import {
  callbackUpdate,
  fakeTransport,
  OWNER_CHAT,
  photoUpdate,
  sentTexts,
  STRANGER_CHAT,
  STRANGER_TEXT,
  TEST_BOT_INFO,
  textUpdate,
  TOKEN,
  type ApiCall,
} from "./helpers.js";

function runtime(run: OwnerRuntime["run"]): OwnerRuntime {
  return { run, reveal: () => undefined };
}

describe("owner filter", () => {
  it("answers the owner and stays silent for every other chat", async () => {
    const prompts: string[] = [];
    const calls: ApiCall[] = [];
    const bot = createTelegramBot({
      token: TOKEN,
      ownerChatId: OWNER_CHAT,
      runtime: runtime((prompt) => {
        prompts.push(prompt);
        return Promise.resolve({ text: "two offers, both satisfy", handoffs: [] });
      }),
      log: {
        write() {
          return undefined;
        },
      },
      fetch: fakeTransport(calls),
      botInfo: TEST_BOT_INFO,
    });

    await bot.handleUpdate(textUpdate(1, Number(STRANGER_CHAT), STRANGER_TEXT));
    expect(calls).toHaveLength(0);
    expect(prompts).toHaveLength(0);

    await bot.handleUpdate(textUpdate(2, Number(OWNER_CHAT), "wool hats under 40.00 USD"));
    expect(prompts).toEqual(["wool hats under 40.00 USD"]);
    expect(sentTexts(calls)).toEqual(["two offers, both satisfy"]);
  });

  it("does not answer a stranger callback, and tells the owner to send text for a photo", async () => {
    const calls: ApiCall[] = [];
    const bot = createTelegramBot({
      token: TOKEN,
      ownerChatId: OWNER_CHAT,
      runtime: runtime(() => Promise.resolve({ text: "unused", handoffs: [] })),
      log: {
        write() {
          return undefined;
        },
      },
      fetch: fakeTransport(calls),
      botInfo: TEST_BOT_INFO,
    });

    await bot.handleUpdate(callbackUpdate(1, Number(STRANGER_CHAT), "not-a-real-button"));
    expect(calls).toHaveLength(0);

    await bot.handleUpdate(photoUpdate(2, Number(OWNER_CHAT)));
    expect(sentTexts(calls)).toEqual(["Send a shopping request as one text message."]);

    await bot.handleUpdate(photoUpdate(3, Number(STRANGER_CHAT)));
    expect(calls).toHaveLength(1);
  });

  it("refuses a request longer than 2000 characters before a run", async () => {
    let runs = 0;
    const calls: ApiCall[] = [];
    const bot = createTelegramBot({
      token: TOKEN,
      ownerChatId: OWNER_CHAT,
      runtime: runtime(() => {
        runs += 1;
        return Promise.resolve({ text: "no", handoffs: [] });
      }),
      log: {
        write() {
          return undefined;
        },
      },
      fetch: fakeTransport(calls),
      botInfo: TEST_BOT_INFO,
    });
    await bot.handleUpdate(textUpdate(1, Number(OWNER_CHAT), "a".repeat(2001)));
    expect(runs).toBe(0);
    expect(sentTexts(calls)[0]).toContain("2000");
  });
});
