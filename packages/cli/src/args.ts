import { parseArgs } from "node:util";
import { parseCountryCode, parseMoney, type CatalogSearchQuery, type Result } from "@tote/core";
import type { RunLimits } from "@tote/agent";
import type { CliOptions, WebOptions } from "./index.js";

/** Usage text, printed by --help and after a usage error. */
export const USAGE = `Usage: tote ask <request> [options]
       tote search <query> [options]
       tote web [options]

tote ask runs the Tote agent on a shopping request: it searches, compares the offers
against your constraints, builds a cart and hands off to the merchant. Tote never pays.

Options for ask:
  --model <provider:model>  Model to use (default: TOTE_MODEL in .env)
  --buyer-ip <address>      Your public IP address (default: TOTE_BUYER_IP in .env)
  --show-handoff            Print the merchant link even when stdout is not a terminal
  --ships-to <country>      Delivery country, ISO 3166-1 alpha-2, for example PL
                            (default: TOTE_SHIPS_TO in .env). Adds a ships-to
                            constraint marked "at checkout": the merchant confirms
                            delivery after you enter your address, so an offer that
                            meets the rest is satisfies_pending_shipping
  --max-steps <n>           Model steps, 1 to 50 (default 12)
  --max-tool-calls <n>      Tool calls, 1 to 200 (default 30)
  --timeout <seconds>       Run time limit, 1 to 1800 (default 120)
  --json                    Print the result as JSON (never contains the merchant link)

Model providers for --model and TOTE_MODEL, with the .env variable of each key:
  anthropic:<model>         ANTHROPIC_API_KEY (claude-sonnet-5-5, claude-haiku-5-5)
  openai:<model>            OPENAI_API_KEY (gpt-6.1-sol, gpt-6-luna)
  google:<model>            GOOGLE_API_KEY and GOOGLE_API_TIER=paid
                            (gemini-3.8-flash, gemini-3.5-flash-lite)
  openrouter:<org>/<model>  OPENROUTER_API_KEY, any OpenRouter model slug,
                            for example openrouter:anthropic/claude-haiku-5.5

Options for search:
  --limit <n>            Products per page, 1 to 50 (default 10)
  --max-price <amount>   Price ceiling in major units, for example 89.99 (needs --currency)
  --currency <code>      ISO 4217 code of --max-price, for example USD
  --ships-to <country>   ISO 3166-1 alpha-2 delivery country, for example PL
  --json                 Print the rows as JSON

tote web serves a local page on 127.0.0.1 where you type requests and see the same
results as tote ask. It prints the page's address, which holds a secret session token,
and runs until Ctrl+C. Nothing is opened, logged or kept after it stops.

Options for web:
  --port <n>             Port on 127.0.0.1, 1024 to 65535 (default: a free port)
  --model, --buyer-ip, --ships-to, --max-steps, --max-tool-calls, --timeout
                         As for ask, applied to every request from the page

  -h, --help             Show this help

Exit codes: 0 ok, 1 no offer met every constraint (ask) or no offers (search),
2 bad flags or configuration, 3 UCP, model or run error.
`;

/** Default page size of `tote search`. */
export const DEFAULT_LIMIT = 10;

/** Longest request `tote ask` accepts, in characters. */
export const MAX_PROMPT_LENGTH = 2000;

/** A parsed command line. */
export type Command =
  | { readonly kind: "help" }
  | { readonly kind: "search"; readonly query: CatalogSearchQuery; readonly json: boolean }
  | { readonly kind: "ask"; readonly options: CliOptions }
  | { readonly kind: "web"; readonly options: WebOptions };

/** A usage error. message names the flag and never echoes its value. */
export interface UsageError {
  readonly message: string;
}

function fail(message: string): Result<never, UsageError> {
  return { ok: false, error: { message } };
}

/** Flags of one command only. --ships-to and --help belong to all three. */
const SEARCH_FLAGS = ["limit", "max-price", "currency"] as const;
const RUN_FLAGS = ["model", "buyer-ip", "max-steps", "max-tool-calls", "timeout"] as const;
const FOREIGN_FLAGS = {
  search: [...RUN_FLAGS, "show-handoff", "port"],
  ask: [...SEARCH_FLAGS, "port"],
  web: [...SEARCH_FLAGS, "show-handoff", "json"],
} as const;

const WHOLE = /^[0-9]{1,4}$/;

/** A whole number flag within [min, max], or a usage error naming the flag. */
function whole(
  flag: string,
  value: string | undefined,
  min: number,
  max: number,
): Result<number | undefined, UsageError> {
  if (value === undefined) return { ok: true, value: undefined };
  const parsed = WHOLE.test(value) ? Number(value) : -1;
  if (parsed < min || parsed > max) {
    return fail(`--${flag} must be a whole number from ${String(min)} to ${String(max)}.`);
  }
  return { ok: true, value: parsed };
}

/**
 * Parses argv (without the node and script entries) with node:util parseArgs. Flags are
 * checked through core parsers; currency and country codes are upper-cased first, so
 * "usd" and "pl" are accepted. Flags of one command are refused on the other.
 */
export function parseCommand(argv: readonly string[]): Result<Command, UsageError> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        limit: { type: "string" },
        "max-price": { type: "string" },
        currency: { type: "string" },
        "ships-to": { type: "string" },
        model: { type: "string" },
        "buyer-ip": { type: "string" },
        "show-handoff": { type: "boolean" },
        "max-steps": { type: "string" },
        "max-tool-calls": { type: "string" },
        timeout: { type: "string" },
        port: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch {
    return fail("Unknown option or missing option value.");
  }
  const { values, positionals } = parsed;
  if (values.help) return { ok: true, value: { kind: "help" } };
  const [command, ...words] = positionals;
  if (command === undefined) return fail("No command given.");
  if (command !== "search" && command !== "ask" && command !== "web") {
    return fail("Unknown command. The commands are ask, search and web.");
  }
  const foreign = FOREIGN_FLAGS[command].find((flag) => values[flag] !== undefined);
  if (foreign !== undefined) return fail(`--${foreign} is not an option of ${command}.`);
  const text = words.join(" ").trim();
  if (command === "web") return parseWeb(text, values);
  if (command === "ask") return parseAsk(text, values);
  if (text === "") return fail('search needs a query, for example: tote search "trail shoes"');

  const limit = whole("limit", values.limit, 1, 50);
  if (!limit.ok) return limit;

  const maxPrice = values["max-price"];
  const currency = values.currency;
  let priceMax;
  if (maxPrice !== undefined || currency !== undefined) {
    if (maxPrice === undefined) return fail("--currency is used only with --max-price.");
    if (currency === undefined) return fail("--max-price needs --currency, for example USD.");
    const money = parseMoney({ amount: maxPrice, currency: currency.toUpperCase() });
    if (!money.ok) return fail(`--max-price or --currency is invalid. ${money.error.hint}`);
    priceMax = money.value;
  }

  let shipToCountry;
  if (values["ships-to"] !== undefined) {
    const country = parseCountryCode(values["ships-to"].toUpperCase());
    if (!country.ok) return fail(`--ships-to is invalid. ${country.error.hint}`);
    shipToCountry = country.value;
  }

  const query: CatalogSearchQuery = {
    query: text,
    target: { kind: "global" },
    limit: limit.value ?? DEFAULT_LIMIT,
    ...(priceMax !== undefined ? { priceMax } : {}),
    ...(shipToCountry !== undefined ? { shipToCountry } : {}),
  };
  return { ok: true, value: { kind: "search", query, json: values.json === true } };
}

/** The ask flags as parseArgs returns them. */
interface AskValues {
  readonly model?: string | undefined;
  readonly "buyer-ip"?: string | undefined;
  readonly "ships-to"?: string | undefined;
  readonly "show-handoff"?: boolean | undefined;
  readonly "max-steps"?: string | undefined;
  readonly "max-tool-calls"?: string | undefined;
  readonly timeout?: string | undefined;
  readonly json?: boolean | undefined;
}

/** The run limit flags of ask and web, checked. */
function runLimits(values: AskValues): Result<Partial<RunLimits>, UsageError> {
  const steps = whole("max-steps", values["max-steps"], 1, 50);
  if (!steps.ok) return steps;
  const calls = whole("max-tool-calls", values["max-tool-calls"], 1, 200);
  if (!calls.ok) return calls;
  const seconds = whole("timeout", values.timeout, 1, 1800);
  if (!seconds.ok) return seconds;
  return {
    ok: true,
    value: {
      ...(steps.value !== undefined ? { maxSteps: steps.value } : {}),
      ...(calls.value !== undefined ? { maxToolCalls: calls.value } : {}),
      ...(seconds.value !== undefined ? { timeoutMs: seconds.value * 1000 } : {}),
    },
  };
}

const PORT = /^[0-9]{4,5}$/;

/** Builds WebOptions for `tote web`. It takes no request words: requests come from the page. */
function parseWeb(
  words: string,
  values: AskValues & { readonly port?: string | undefined },
): Result<Command, UsageError> {
  if (words !== "") return fail("web takes no request. Type requests in the page.");
  let port: number | undefined;
  if (values.port !== undefined) {
    port = PORT.test(values.port) ? Number(values.port) : -1;
    if (port < 1024 || port > 65535) {
      return fail("--port must be a whole number from 1024 to 65535.");
    }
  }
  const limits = runLimits(values);
  if (!limits.ok) return limits;
  const options: WebOptions = {
    ...(port !== undefined ? { port } : {}),
    ...(values.model !== undefined ? { model: values.model } : {}),
    ...(values["buyer-ip"] !== undefined ? { buyerIp: values["buyer-ip"] } : {}),
    ...(values["ships-to"] !== undefined ? { shipsTo: values["ships-to"] } : {}),
    ...(Object.keys(limits.value).length > 0 ? { limits: limits.value } : {}),
  };
  return { ok: true, value: { kind: "web", options } };
}

/**
 * Builds CliOptions for `tote ask`. The model id, buyer IP and ships-to country are checked
 * with the configuration, so the error names the flag or the variable it came from.
 */
function parseAsk(prompt: string, values: AskValues): Result<Command, UsageError> {
  if (prompt === "") {
    return fail('ask needs a request, for example: tote ask "trail shoes, size 10, under 100 USD"');
  }
  if ([...prompt].length > MAX_PROMPT_LENGTH) {
    return fail(`The request is longer than ${String(MAX_PROMPT_LENGTH)} characters.`);
  }
  const checked = runLimits(values);
  if (!checked.ok) return checked;
  const limits = checked.value;
  const options: CliOptions = {
    prompt,
    json: values.json === true,
    showHandoff: values["show-handoff"] === true,
    ...(values.model !== undefined ? { model: values.model } : {}),
    ...(values["buyer-ip"] !== undefined ? { buyerIp: values["buyer-ip"] } : {}),
    ...(values["ships-to"] !== undefined ? { shipsTo: values["ships-to"] } : {}),
    ...(Object.keys(limits).length > 0 ? { limits } : {}),
  };
  return { ok: true, value: { kind: "ask", options } };
}
