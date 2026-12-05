/**
 * `tote web` (T-18): a local page for `tote ask`, served on 127.0.0.1 only.
 * - Every path starts with a random session token (32 bytes, base64url) made at each start.
 *   A request without it gets 403, before anything else is read.
 * - The Host header must name 127.0.0.1 or localhost with this port (DNS rebinding guard),
 *   and a POST must carry this page's Origin and a JSON body. No CORS headers are ever sent.
 * - The page shows progress, the answer and the constraint table. A continue_url leaves
 *   the process only in the answer to a click on "Go to cart" or "Go to checkout"; the page
 *   opens it in a new tab and shows it nowhere. The server logs nothing per request; run progress goes to the page only.
 * - Nothing is kept beyond the process: the last MAX_KEPT_RUNS runs' vaults live in memory.
 * - Browse mode (T-19) posts to api/browse: one catalog search, no model. Cards go to the
 *   page; only each offer's variant id and shop are kept, in memory, for api/cart.
 * - api/cart (T-25) creates one merchant cart from offers api/browse returned in this
 *   process, at most CART_RATE_MAX per minute, and answers the page's click with the
 *   cart's continue_url. Ask mode's "Go to cart" and "Go to checkout" use api/handoff.
 * The CSP allows only this origin's script, style and fetch, and images from this origin and
 * cdn.shopify.com; the page renders every value with textContent, so product text cannot
 * become markup.
 */
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { ContinueUrl, HandoffRef, HandoffVault } from "@tote/core";
import { MAX_PROMPT_LENGTH } from "./args.js";
import { askView } from "./ask-output.js";
import type { AskOutcome } from "./ask.js";
import { BrowseError, type BrowsePage, type BrowseRequest } from "./browse.js";
import {
  CART_RATE_MAX,
  CART_RATE_WINDOW_MS,
  CartError,
  OfferRegistry,
  RateWindow,
  parseCartRequest,
  type BrowseCartRequest,
} from "./cart.js";
import type { Writer } from "./io.js";

/** Largest request body the page sends, in bytes. A request is at most 2000 characters. */
export const MAX_BODY_BYTES = 16 * 1024;

/** Runs whose handoffs the page can still reveal. Older runs are forgotten. */
export const MAX_KEPT_RUNS = 20;

/** The static files of the page, served from packages/cli/web. */
const WEB_DIR = join(import.meta.dirname, "..", "web");

const ASSETS: Readonly<Record<string, { readonly file: string; readonly type: string }>> = {
  "": { file: "index.html", type: "text/html; charset=utf-8" },
  "app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "app.css": { file: "app.css", type: "text/css; charset=utf-8" },
  // The site's fonts (SIL Open Font License 1.1, texts in web/fonts), used by app.css.
  "fonts/urbanist-latin-wght-normal.woff2": {
    file: "fonts/urbanist-latin-wght-normal.woff2",
    type: "font/woff2",
  },
  "fonts/dm-mono-latin-400-normal.woff2": {
    file: "fonts/dm-mono-latin-400-normal.woff2",
    type: "font/woff2",
  },
};

/** The routes that take a POST from the page. */
const API_ROUTES: ReadonlySet<string> = new Set([
  "api/ask",
  "api/browse",
  "api/cart",
  "api/handoff",
]);

const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https://cdn.shopify.com; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
} as const;

/** Runs one request from the page. stderr lines go to the page as progress. */
export type WebRun = (prompt: string, stderr: Writer, signal: AbortSignal) => Promise<AskOutcome>;

/** Runs one browse search from the page. Throws BrowseError for a refused or failed search. */
export type WebBrowse = (request: BrowseRequest, signal: AbortSignal) => Promise<BrowsePage>;

/**
 * Creates one merchant cart from a checked browse cart request and returns its
 * continue_url. Throws CartError for a refused or failed cart.
 */
export type WebCart = (request: BrowseCartRequest, signal: AbortSignal) => Promise<ContinueUrl>;

/** Options for startWebServer. */
export interface WebServerOptions {
  /** Port on 127.0.0.1. Default 0: the system picks a free one. */
  readonly port?: number;
  readonly run: WebRun;
  readonly browse: WebBrowse;
  readonly cart: WebCart;
  /** Clock of the api/cart rate limit. Tests pass a fake one. Default Date.now. */
  readonly now?: () => number;
}

/** The running page. */
export interface WebServer {
  /** http://127.0.0.1:<port>/<token>/: the only address that answers. Holds the token. */
  readonly url: string;
  readonly port: number;
  /** The node:http server. Tests send requests to it. */
  readonly server: Server;
  close(): Promise<void>;
}

/** A listen failure, such as a port in use. */
export class WebListenError extends Error {
  readonly port: number;

  constructor(port: number) {
    super(`Could not listen on 127.0.0.1:${String(port)}.`);
    this.name = "WebListenError";
    this.port = port;
  }
}

interface KeptRun {
  readonly vault: HandoffVault;
  readonly handoffs: readonly HandoffRef[];
}

/** A request the server refuses, with its status and a fixed message for the page. */
class Refusal {
  readonly status: number;
  readonly message: string;
  /** Seconds for a Retry-After header, for a 429. */
  readonly retryAfter: number | undefined;

  constructor(status: number, message: string, retryAfter?: number) {
    this.status = status;
    this.message = message;
    this.retryAfter = retryAfter;
  }
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { ...SECURITY_HEADERS, "content-type": type });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(value));
}

/** Whether two strings are equal, in time that does not depend on where they differ. */
function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Reads a JSON body of at most MAX_BODY_BYTES. */
async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new Refusal(413, "The request is too large.");
    chunks.push(buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return value;
  } catch {
    throw new Refusal(400, "The request body is not JSON.");
  }
}

/** A string field of a parsed JSON object, or undefined. */
function field(value: unknown, name: string): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const found: unknown = Object.getOwnPropertyDescriptor(value, name)?.value;
  return typeof found === "string" ? found : undefined;
}

/**
 * A Writer that splits text into lines and passes each complete line, without the
 * "tote: " prefix, to line. flush passes a last line without a line break.
 */
function lineWriter(line: (text: string) => void): Writer & { flush(): void } {
  let pending = "";
  return {
    write(text: string) {
      pending += text;
      let end = pending.indexOf("\n");
      while (end >= 0) {
        const one = pending.slice(0, end);
        pending = pending.slice(end + 1);
        if (one.trim() !== "") line(one.replace(/^tote: /, ""));
        end = pending.indexOf("\n");
      }
      return true;
    },
    flush() {
      if (pending.trim() !== "") line(pending.replace(/^tote: /, ""));
      pending = "";
    },
  };
}

/** Starts the page on 127.0.0.1. Rejects with WebListenError when the port is taken. */
export async function startWebServer(options: WebServerOptions): Promise<WebServer> {
  const token = randomBytes(32).toString("base64url");
  const assets = new Map(
    Object.entries(ASSETS).map(([path, asset]) => [
      path,
      { type: asset.type, body: readFileSync(join(WEB_DIR, asset.file)) },
    ]),
  );
  const runs = new Map<string, KeptRun>();
  const offers = new OfferRegistry();
  const cartWindow = new RateWindow(CART_RATE_MAX, CART_RATE_WINDOW_MS, options.now);
  let busy = false;
  let port = 0;

  const keep = (outcome: AskOutcome): string | undefined => {
    if (outcome.run === undefined) return undefined;
    const id = randomUUID();
    runs.set(id, {
      vault: outcome.run.vault,
      handoffs: outcome.run.report.handoffs.flatMap((info) =>
        info.cartHandoff === undefined ? [info.handoff] : [info.handoff, info.cartHandoff],
      ),
    });
    while (runs.size > MAX_KEPT_RUNS) {
      const oldest = runs.keys().next();
      if (oldest.done === true) break;
      runs.delete(oldest.value);
    }
    return id;
  };

  const ask = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const prompt = field(await readJson(req), "prompt")?.trim();
    if (prompt === undefined || prompt === "") throw new Refusal(400, "Type a request first.");
    if ([...prompt].length > MAX_PROMPT_LENGTH) {
      throw new Refusal(400, `The request is longer than ${String(MAX_PROMPT_LENGTH)} characters.`);
    }
    if (busy) throw new Refusal(409, "A request is already running. Wait for it to finish.");
    busy = true;
    const stop = new AbortController();
    res.on("close", () => {
      stop.abort();
    });
    try {
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        "content-type": "application/x-ndjson; charset=utf-8",
      });
      const event = (value: unknown): void => {
        if (!res.writableEnded) res.write(`${JSON.stringify(value)}\n`);
      };
      const progress = lineWriter((text) => {
        event({ type: "progress", text });
      });
      let outcome: AskOutcome;
      try {
        outcome = await options.run(prompt, progress, stop.signal);
      } catch (error) {
        progress.flush();
        // Anything else is a bug. Its message could hold anything, so only the name is shown.
        const name = error instanceof Error ? error.name : "unknown";
        event({ type: "error", message: `Unexpected error (${name}). Please report it.` });
        res.end();
        return;
      }
      progress.flush();
      const run = keep(outcome);
      event({
        type: "result",
        code: outcome.code,
        ...(run !== undefined && outcome.run !== undefined
          ? { run, view: askView(outcome.run.report) }
          : {}),
      });
      res.end();
    } finally {
      busy = false;
    }
  };

  const browse = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson(req);
    const optional = (name: string): Record<string, string> => {
      const value = field(body, name);
      return value === undefined ? {} : { [name]: value };
    };
    const request: BrowseRequest = {
      query: field(body, "query") ?? "",
      ...optional("maxPrice"),
      ...optional("currency"),
      ...optional("shipsTo"),
      ...optional("cursor"),
    };
    const stop = new AbortController();
    res.on("close", () => {
      stop.abort();
    });
    let page: BrowsePage;
    try {
      page = await options.browse(request, stop.signal);
    } catch (error) {
      if (error instanceof BrowseError) throw new Refusal(error.status, error.message);
      throw error;
    }
    offers.record(page.cards);
    sendJson(res, 200, page);
  };

  const cart = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const wait = cartWindow.take();
    if (wait > 0) {
      const seconds = Math.ceil(wait / 1000);
      throw new Refusal(
        429,
        `Too many carts in one minute. Wait ${String(seconds)} s and try again.`,
        seconds,
      );
    }
    const body = await readJson(req);
    const stop = new AbortController();
    res.on("close", () => {
      stop.abort();
    });
    let url: ContinueUrl;
    try {
      url = await options.cart(parseCartRequest(body, offers), stop.signal);
    } catch (error) {
      if (error instanceof CartError) throw new Refusal(error.status, error.message);
      throw error;
    }
    // The only other place `tote web` reveals a continue_url: this response to the click.
    sendJson(res, 200, { url: url.reveal() });
  };

  const reveal = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = await readJson(req);
    const kept = runs.get(field(body, "run") ?? "");
    const wanted = field(body, "handoff");
    const handoff = kept?.handoffs.find((ref) => ref === wanted);
    const url = handoff === undefined ? undefined : kept?.vault.resolve(handoff);
    if (url === undefined) {
      throw new Refusal(404, "This checkout link is no longer available. Run the request again.");
    }
    // The only place `tote web` reveals a continue_url: this response to the page.
    sendJson(res, 200, { url: url.reveal() });
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const host = req.headers.host?.toLowerCase();
    const origins = [`127.0.0.1:${String(port)}`, `localhost:${String(port)}`];
    if (host === undefined || !origins.includes(host)) {
      send(res, 403, "text/plain; charset=utf-8", "Forbidden");
      return;
    }
    const path = (req.url ?? "").split(/[?#]/, 1)[0] ?? "";
    const prefix = `/${token}/`;
    if (!sameSecret(path.slice(0, prefix.length), prefix)) {
      send(res, 403, "text/plain; charset=utf-8", "Forbidden");
      return;
    }
    const route = path.slice(prefix.length);
    const asset = assets.get(route);
    if (asset !== undefined) {
      if (req.method !== "GET") {
        res.setHeader("allow", "GET");
        send(res, 405, "text/plain; charset=utf-8", "Method not allowed");
        return;
      }
      send(res, 200, asset.type, asset.body);
      return;
    }
    if (!API_ROUTES.has(route)) {
      send(res, 404, "text/plain; charset=utf-8", "Not found");
      return;
    }
    if (req.method !== "POST") {
      res.setHeader("allow", "POST");
      send(res, 405, "text/plain; charset=utf-8", "Method not allowed");
      return;
    }
    if (req.headers.origin !== `http://${host}`) {
      throw new Refusal(403, "Requests must come from the Tote page.");
    }
    if (!(req.headers["content-type"] ?? "").startsWith("application/json")) {
      throw new Refusal(415, "Send JSON.");
    }
    if (route === "api/ask") await ask(req, res);
    else if (route === "api/browse") await browse(req, res);
    else if (route === "api/cart") await cart(req, res);
    else await reveal(req, res);
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (error instanceof Refusal) {
        if (error.retryAfter !== undefined) res.setHeader("retry-after", String(error.retryAfter));
        sendJson(res, error.status, { error: error.message });
      } else sendJson(res, 500, { error: "Unexpected error. Please report it." });
    });
  });
  const wanted = options.port ?? 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", () => {
      reject(new WebListenError(wanted));
    });
    server.listen(wanted, "127.0.0.1", () => {
      resolve();
    });
  });
  const address: AddressInfo | string | null = server.address();
  port = typeof address === "object" && address !== null ? address.port : 0;

  return {
    url: `http://127.0.0.1:${String(port)}/${token}/`,
    port,
    server,
    close() {
      runs.clear();
      return new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}
