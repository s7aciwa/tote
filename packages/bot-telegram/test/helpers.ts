import type { AgentRunResult, HandoffRef, OptedOutModelAdapter } from "@tote/agent";
import type { Update, UserFromGetMe } from "grammy/types";
import type { Env, ModelRegistry, OwnerRuntime, TurnResult, Writer } from "../src/index.js";

/** A public address core's parser accepts. It never leaves the fake client. */
export const BUYER_IP = "81.2.69.142";

export const TOKEN = "999001:telegram-sentinel-token-EEE";
export const PROVIDER_KEY = "sentinel-provider-key-BBB";
export const SHOPIFY_SECRET = "shopify-sentinel-secret-DDD";
export const CONTINUE_URL = "https://example.invalid/continue/t10-sentinel-ccc";

/**
 * getMe payload so tests can call handleUpdate without a network getMe.
 * Fields are the ones UserFromGetMe requires (grammY types 5.0.0 / Bot API getMe).
 */
export const TEST_BOT_INFO: UserFromGetMe = {
  id: 1,
  is_bot: true,
  first_name: "Tote",
  username: "tote_bot",
  can_join_groups: false,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
  can_manage_bots: false,
  supports_join_request_queries: false,
};

export const OWNER_CHAT = "424242";
export const STRANGER_CHAT = "777001";
export const STRANGER_TEXT = "stranger-phrase-should-not-be-logged";

/** Environment that parses. The provider key is present so a log of env would show it. */
export function ownerEnv(extra: Env = {}): Env {
  return {
    TOTE_AGENT_PROFILE_URL: "https://example.invalid/tote/agent-profile.json",
    TOTE_MODEL: "fake:scripted",
    TOTE_BUYER_IP: BUYER_IP,
    SHOPIFY_CLIENT_ID: "test-client-id",
    SHOPIFY_CLIENT_SECRET: SHOPIFY_SECRET,
    TELEGRAM_BOT_TOKEN: TOKEN,
    TELEGRAM_CHAT_ID: OWNER_CHAT,
    ANTHROPIC_API_KEY: PROVIDER_KEY,
    ...extra,
  };
}

/** Captures log lines. */
export function captureLog(): { readonly log: Writer; readonly text: () => string } {
  const lines: string[] = [];
  return {
    log: {
      write(line: string) {
        lines.push(line);
      },
    },
    text: () => lines.join(""),
  };
}

/** A registry whose factory returns the given adapter and does not read env. */
export function fakeRegistry(model: OptedOutModelAdapter): ModelRegistry {
  return new Map([["fake", () => ({ ok: true, value: model })]]);
}

/** Adapter that fails if the loop calls it. Spy runs replace the agent. */
export function unusedModel(): OptedOutModelAdapter {
  return {
    id: "fake:scripted",
    trainingOptOut: "sent",
    step() {
      return Promise.reject(new Error("model step was not expected"));
    },
  };
}

/** A finished run with no tools and no handoffs. */
export function answered(text: string): AgentRunResult {
  return {
    outcome: "answered",
    answer: text,
    constraintResults: [],
    extractionNotes: [],
    carts: [],
    handoffs: [],
    constraintOverrides: 0,
    overrideAttempts: 0,
    steps: 1,
    usage: { inputTokens: 10, outputTokens: 4 },
    durationMs: 5,
    topShops: { offersChecked: 0, shops: [] },
  };
}

/** A private-chat text update. */
export function textUpdate(updateId: number, chatId: number, text: string): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_700_000_000,
      chat: { id: chatId, type: "private", first_name: "Owner" },
      from: { id: chatId, is_bot: false, first_name: "Owner" },
      text,
    },
  };
}

/** A private-chat photo, so the update is a message with no text. */
export function photoUpdate(updateId: number, chatId: number): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1_700_000_000,
      chat: { id: chatId, type: "private", first_name: "Owner" },
      from: { id: chatId, is_bot: false, first_name: "Owner" },
      photo: [{ file_id: "file", file_unique_id: "uniq", width: 1, height: 1 }],
    },
  };
}

/** A callback query whose message sits in chatId. */
export function callbackUpdate(updateId: number, chatId: number, data: string): Update {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb-${String(updateId)}`,
      from: { id: chatId, is_bot: false, first_name: "Owner" },
      chat_instance: "test-instance",
      data,
      message: {
        message_id: 1,
        date: 1_700_000_000,
        chat: { id: chatId, type: "private", first_name: "Owner" },
        text: "previous",
      },
    },
  };
}

export interface ApiCall {
  readonly method: string;
  readonly payload: unknown;
}

/**
 * grammY `client.fetch` (ApiClientOptions in grammY 1.46.0). Records the method and the
 * JSON body, then returns a Bot API success. The request URL is not kept: it contains
 * the bot token. This function does not call the network.
 */
export function fakeTransport(calls: ApiCall[]): typeof fetch {
  return (input, init) => {
    const method = methodName(input);
    const payload = parseBody(init?.body);
    calls.push({ method, payload });
    const result =
      method === "answerCallbackQuery"
        ? true
        : {
            message_id: calls.length,
            date: 1_700_000_000,
            chat: { id: 1, type: "private" as const, first_name: "Owner" },
            text: textOf(payload),
          };
    return Promise.resolve(Response.json({ ok: true, result }));
  };
}

/** The last path segment of the Bot API URL, which is the method name, not the token. */
function methodName(input: Parameters<typeof fetch>[0]): string {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const slash = url.lastIndexOf("/");
  return slash === -1 ? "" : url.slice(slash + 1);
}

function parseBody(body: unknown): unknown {
  if (typeof body !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(body);
    return parsed;
  } catch {
    return {};
  }
}

function textOf(payload: unknown): string {
  return readString(payload, "text") ?? "";
}

/** sendMessage texts, in call order. */
export function sentTexts(calls: readonly ApiCall[]): string[] {
  const texts: string[] = [];
  for (const call of calls) {
    if (call.method !== "sendMessage") continue;
    const text = readString(call.payload, "text");
    if (text !== undefined) texts.push(text);
  }
  return texts;
}

/** callback_data values on the last sendMessage that had an inline keyboard. */
export function callbackData(calls: readonly ApiCall[]): string[] {
  const ids: string[] = [];
  for (const call of calls) {
    if (call.method !== "sendMessage") continue;
    const markup = readObject(call.payload, "reply_markup");
    const rows = markup === undefined ? undefined : readUnknown(markup, "inline_keyboard");
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      for (const button of row) {
        const data = readString(button, "callback_data");
        if (data !== undefined) ids.push(data);
      }
    }
  }
  return ids;
}

function readUnknown(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function readString(value: unknown, key: string): string | undefined {
  const found = readUnknown(value, key);
  return typeof found === "string" ? found : undefined;
}

function readObject(value: unknown, key: string): object | undefined {
  const found = readUnknown(value, key);
  return typeof found === "object" && found !== null ? found : undefined;
}

/** A runtime whose run and reveal the test supplies. */
export function manualRuntime(
  run: (prompt: string) => Promise<TurnResult>,
  reveal: (ref: HandoffRef) => string | undefined = () => undefined,
): OwnerRuntime {
  return { run, reveal };
}
