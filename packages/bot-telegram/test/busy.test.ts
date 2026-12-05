import { describe, expect, it } from "vitest";
import { createTelegramBot, BUSY_REPLY, type OwnerRuntime } from "../src/index.js";
import {
  fakeTransport,
  OWNER_CHAT,
  sentTexts,
  TEST_BOT_INFO,
  textUpdate,
  TOKEN,
  type ApiCall,
} from "./helpers.js";

describe("one run at a time", () => {
  it("replies busy and does not start a second run", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let runs = 0;
    const runtime: OwnerRuntime = {
      run(prompt) {
        runs += 1;
        return gate.then(() => ({ text: `done:${prompt}`, handoffs: [] }));
      },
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
    const owner = Number(OWNER_CHAT);

    const first = bot.handleUpdate(textUpdate(1, owner, "first request"));
    await Promise.resolve();
    const second = bot.handleUpdate(textUpdate(2, owner, "second request"));
    await second;

    expect(runs).toBe(1);
    expect(sentTexts(calls)).toEqual([BUSY_REPLY]);

    release();
    await first;
    expect(runs).toBe(1);
    expect(sentTexts(calls)).toEqual([BUSY_REPLY, "done:first request"]);
  });
});
