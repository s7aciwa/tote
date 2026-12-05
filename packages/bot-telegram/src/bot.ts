/**
 * Telegram surface (ADR-001 decision 12). Long polling only: the caller uses bot.start().
 * grammY 1.46.0. No webhook and no listening port.
 *
 * Docs, fetched 2026-11-20:
 * https://grammy.dev/guide/deployment-types
 * https://grammy.dev/plugins/keyboard
 * https://grammy.dev/advanced/transformers
 * https://core.telegram.org/bots/api#inlinekeyboardbutton (callback_data is 1 to 64 bytes)
 */
import { randomBytes } from "node:crypto";
import { Bot, InlineKeyboard, type Context } from "grammy";
import type { UserFromGetMe } from "grammy/types";
import type { HandoffRef } from "@tote/agent";
import type { OwnerRuntime, TurnHandoff } from "./run.js";
import type { Writer } from "./io.js";

/** Inline button label. The owner taps this once to receive the merchant link. */
export const CHECKOUT_BUTTON_LABEL = "Show checkout link";

/** Warning sent with the link, and only with the link. */
export const CHECKOUT_WARNING = "This link opens the merchant checkout. Tote never pays.";

/** Reply when the owner sends a message while a run for this chat is in progress. */
export const BUSY_REPLY = "Tote is busy with your previous message. Wait for it to finish.";

/** Reply when the owner taps a button that was already used or is unknown. No link. */
export const ALREADY_SHOWN = "This checkout link was already shown.";

/** Reply when the vault no longer has the link. */
export const LINK_GONE = "This checkout link is no longer available.";

/** Same limit as `tote ask`. Counted in Unicode code points. */
export const MAX_PROMPT_LENGTH = 2000;

/** One button waiting for the owner's tap. callback data is the map key, never the URL. */
interface PendingLink {
  readonly chatId: string;
  readonly ref: HandoffRef;
  used: boolean;
}

/** What createTelegramBot needs. token is the raw bot token grammY requires. */
export interface TelegramBotOptions {
  readonly token: string;
  readonly ownerChatId: string;
  readonly runtime: OwnerRuntime;
  readonly log: Writer;
  /** Replaces grammY's fetch. Tests pass a function that never calls the network. */
  readonly fetch?: typeof fetch;
  /**
   * Skips getMe. Tests set this so handleUpdate does not call Telegram.
   * Production leaves it unset, and bot.start() loads it with getMe.
   */
  readonly botInfo?: UserFromGetMe;
  /** Aborts a run when the process is stopping. */
  readonly signal?: AbortSignal;
}

/**
 * The bot. Replies only in ownerChatId. Other chats get no API call and no log line.
 * One runAgent at a time for that chat. The merchant link is sent only after the owner
 * taps the matching button, once.
 */
export function createTelegramBot(options: TelegramBotOptions): Bot {
  const { ownerChatId, runtime, log } = options;
  const busy = new Set<string>();
  const pending = new Map<string, PendingLink>();
  const bot = new Bot(options.token, {
    client: {
      sensitiveLogs: false,
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    },
    ...(options.botInfo !== undefined ? { botInfo: options.botInfo } : {}),
  });

  bot.catch((error) => {
    const cause = error.error;
    const name = cause instanceof Error ? cause.name : "unknown";
    log.write(`tote-bot: update failed (${name}).\n`);
  });

  bot.on("message:text", async (ctx) => {
    const chatId = String(ctx.chat.id);
    if (chatId !== ownerChatId) return;
    const text = ctx.message.text;
    if (text.trim() === "") return;
    if ([...text].length > MAX_PROMPT_LENGTH) {
      await ctx.reply(`The request is longer than ${String(MAX_PROMPT_LENGTH)} characters.`);
      return;
    }
    if (busy.has(chatId)) {
      await ctx.reply(BUSY_REPLY);
      return;
    }
    busy.add(chatId);
    try {
      const turn = await runtime.run(text, options.signal);
      const buttons = remember(pending, chatId, turn.handoffs);
      await sendText(ctx, turn.text, buttons);
    } catch (error) {
      const name = error instanceof Error ? error.name : "unknown";
      log.write(`tote-bot: update failed (${name}).\n`);
      await ctx.reply("Tote could not finish that request.");
    } finally {
      busy.delete(chatId);
    }
  });

  bot.on("message", async (ctx) => {
    if (ctx.message.text !== undefined) return;
    if (String(ctx.chat.id) !== ownerChatId) return;
    await ctx.reply("Send a shopping request as one text message.");
  });

  bot.on("callback_query:data", async (ctx) => {
    const chat = ctx.chat;
    if (chat === undefined || String(chat.id) !== ownerChatId) return;
    const entry = pending.get(ctx.callbackQuery.data);
    if (entry === undefined || entry.used || entry.chatId !== ownerChatId) {
      await ctx.answerCallbackQuery();
      await ctx.reply(ALREADY_SHOWN);
      return;
    }
    entry.used = true;
    pending.delete(ctx.callbackQuery.data);
    const url = runtime.reveal(entry.ref);
    await ctx.answerCallbackQuery();
    if (url === undefined) {
      await ctx.reply(LINK_GONE);
      return;
    }
    await ctx.reply(`${CHECKOUT_WARNING}\n${url}`);
  });

  return bot;
}

/**
 * Stores one opaque id per handoff and returns the rows for the inline keyboard.
 * The id is 16 random bytes in base64url (22 characters), inside Telegram's 64-byte
 * callback_data limit. It is not the URL and not the HandoffRef.
 */
function remember(
  pending: Map<string, PendingLink>,
  chatId: string,
  handoffs: readonly TurnHandoff[],
): InlineKeyboard | undefined {
  if (handoffs.length === 0) return undefined;
  const keyboard = new InlineKeyboard();
  for (const handoff of handoffs) {
    let id: string;
    do {
      id = randomBytes(16).toString("base64url");
    } while (pending.has(id));
    pending.set(id, { chatId, ref: handoff.ref, used: false });
    keyboard.text(CHECKOUT_BUTTON_LABEL, id).row();
  }
  return keyboard;
}

/** Sends text, with the checkout buttons when this turn has handoffs. */
async function sendText(
  ctx: Context,
  text: string,
  keyboard: InlineKeyboard | undefined,
): Promise<void> {
  if (keyboard === undefined) {
    await ctx.reply(text);
    return;
  }
  await ctx.reply(text, { reply_markup: keyboard });
}
