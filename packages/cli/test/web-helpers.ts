// Helpers for the `tote web` tests: in-process HTTP requests to the server, the CLI started
// with fakes, and a small fake DOM to run web/app.js in a vm context.
//
// Requests go over an in-process stream pair handed to the node:http server, so the network
// guard on TCP connects stays on. listen() calls dns.lookup even for an IP literal, so
// installLiteralLookup lets dns.lookup answer IP literals only (as packages/mcp tests do).
import dns from "node:dns";
import { request, type Server } from "node:http";
import { isIP } from "node:net";
import { duplexPair } from "node:stream";
import { afterAll, beforeAll } from "vitest";
import type { OptedOutModelAdapter } from "@tote/agent";
import type { UcpRequest, UcpResponse } from "@tote/core";
import { createRunCli, type Env, type WebServer } from "../src/index.js";
import {
  ANON_ENV,
  fakeClients,
  fakeRegistry,
  shopifyFixtures,
  type FakeClients,
} from "./ask-helpers.js";

function literalLookup(host: string, ...rest: readonly unknown[]): void {
  const callback = rest[rest.length - 1];
  if (typeof callback !== "function") throw new Error("literalLookup needs a callback");
  const all = Reflect.get(Object(rest.length > 1 ? rest[0] : {}), "all") === true;
  const family = isIP(host);
  const answer: readonly unknown[] =
    family === 0
      ? [new Error(`literalLookup refuses the name ${host}`)]
      : all
        ? [null, [{ address: host, family }]]
        : [null, host, family];
  Reflect.apply(callback, undefined, answer);
}

/** Lets dns.lookup answer IP literals while the calling test file runs. */
export function installLiteralLookup(): void {
  const guarded: unknown = Reflect.get(dns, "lookup");
  beforeAll(() => {
    Reflect.set(dns, "lookup", literalLookup);
  });
  afterAll(() => {
    Reflect.set(dns, "lookup", guarded);
  });
}

/** One HTTP reply. */
export interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
}

/** Options of one request. host defaults to 127.0.0.1:<port>. */
export interface SendOptions {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

/** Sends one request to the server over an in-process stream pair. */
export function send(
  server: Server,
  port: number,
  path: string,
  options: SendOptions = {},
): Promise<Reply> {
  const [clientSide, serverSide] = duplexPair();
  server.emit("connection", serverSide);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        method: options.method ?? "GET",
        path,
        headers: { host: `127.0.0.1:${String(port)}`, ...options.headers },
        createConnection: () => clientSide,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          body += chunk;
        });
        res.on("end", () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

/** The path part of the server's URL: /<token>/. */
export function basePath(web: WebServer): string {
  return new URL(web.url).pathname;
}

/** A POST as the page sends it: same Origin, JSON body. */
export function postJson(web: WebServer, route: string, value: unknown): Promise<Reply> {
  return send(web.server, web.port, `${basePath(web)}${route}`, {
    method: "POST",
    headers: {
      origin: `http://127.0.0.1:${String(web.port)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(value),
  });
}

/** The NDJSON lines of a reply, parsed. */
export function events(reply: Reply): unknown[] {
  return reply.body
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line): unknown => JSON.parse(line));
}

/** A running `tote web` started through createRunCli with fakes. */
export interface WebRun {
  readonly web: WebServer;
  readonly clients: FakeClients;
  /** Stops the server and resolves the exit code. */
  stop(): Promise<number>;
  stdout(): string;
  stderr(): string;
}

/** Options for startWeb. */
export interface StartWebOptions {
  readonly model: OptedOutModelAdapter;
  readonly env?: Env;
  readonly argv?: readonly string[];
  /** The search_catalog body for shopifyFixtures. Ignored when respond is given. */
  readonly fixtures?: Parameters<typeof shopifyFixtures>[0];
  /** Answers every UCP request instead of shopifyFixtures. */
  readonly respond?: (request: UcpRequest) => UcpResponse;
  /** Tier of the fake clients. Default anonymous; token allows checkouts. */
  readonly tier?: "anonymous" | "token";
}

/** Runs `tote web` with the fake clients. Rejects with the exit code if it never listens. */
export async function startWeb(options: StartWebOptions): Promise<WebRun> {
  let stdout = "";
  let stderr = "";
  const clients = fakeClients({
    fixtures: options.respond ?? shopifyFixtures(options.fixtures),
    ...(options.tier !== undefined ? { tier: options.tier } : {}),
  });
  const stop = new AbortController();
  let listening: (web: WebServer) => void = () => undefined;
  const started = new Promise<WebServer>((resolve) => {
    listening = resolve;
  });
  const cli = createRunCli({
    env: options.env ?? ANON_ENV,
    stdout: { write: (text: string) => (stdout += text) },
    stderr: { write: (text: string) => (stderr += text) },
    createClient: clients.createClient,
    models: fakeRegistry(options.model),
    stopSignal: stop.signal,
    onWebListening: listening,
  });
  const done = cli(["web", ...(options.argv ?? [])]);
  const web = await Promise.race([
    started,
    done.then((code) => {
      throw new Error(`tote web exited with ${String(code)}: ${stderr}`);
    }),
  ]);
  return {
    web,
    clients,
    stop: async () => {
      stop.abort();
      return done;
    },
    stdout: () => stdout,
    stderr: () => stderr,
  };
}

/** A minimal DOM element: enough for web/app.js. Any HTML-parsing entry point throws. */
export class FakeElement {
  readonly children: FakeElement[] = [];
  parent: FakeElement | undefined;
  className = "";
  hidden = false;
  disabled = false;
  value = "";
  readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  private text = "";

  readonly tagName: string;

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  get textContent(): string {
    return this.children.length > 0
      ? this.children.map((child) => child.textContent).join("")
      : this.text;
  }

  set textContent(value: string) {
    this.children.length = 0;
    this.text = value;
  }

  set innerHTML(_: string) {
    throw new Error("innerHTML is not allowed");
  }

  set outerHTML(_: string) {
    throw new Error("outerHTML is not allowed");
  }

  insertAdjacentHTML(): never {
    throw new Error("insertAdjacentHTML is not allowed");
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      if (!(node instanceof FakeElement)) throw new Error("only elements are appended");
      node.parent = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    this.text = "";
    this.append(...nodes);
  }

  replaceWith(node: FakeElement): void {
    const siblings = this.parent?.children;
    const index = siblings?.indexOf(this) ?? -1;
    if (siblings === undefined || index < 0) throw new Error("not attached");
    siblings[index] = node;
    node.parent = this.parent;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  /** Fires an event with a preventDefault that does nothing. */
  fire(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener({ preventDefault() {} });
  }

  /** Every element below this one, depth first. */
  all(): FakeElement[] {
    return this.children.flatMap((child) => [child, ...child.all()]);
  }
}

/** The elements index.html gives app.js, by id. */
export const PAGE_IDS = [
  "ask",
  "prompt",
  "submit",
  "error",
  "progress",
  "steps",
  "result",
  "tab-browse",
  "tab-ask",
  "browse-panel",
  "ask-panel",
  "browse",
  "query",
  "max-price",
  "currency",
  "ships-to",
  "browse-submit",
  "browse-error",
  "browse-status",
  "browse-shops",
  "cards",
  "more",
  "cart",
  "cart-summary",
  "cart-groups",
];

/** The ids of the page's forms. */
const FORMS = new Set(["ask", "browse"]);

/** A fake document with the page's elements and a record of every created tag. */
export function fakeDocument(): {
  readonly document: unknown;
  readonly byId: ReadonlyMap<string, FakeElement>;
  readonly created: string[];
} {
  const byId = new Map(PAGE_IDS.map((id) => [id, new FakeElement(FORMS.has(id) ? "form" : "div")]));
  const created: string[] = [];
  const document = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => {
      created.push(tag);
      return new FakeElement(tag);
    },
  };
  return { document, byId, created };
}

/** fetch as app.js calls it. */
export type PageFetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<Response>;

/**
 * fetch for app.js: resolves the page's relative URL against /<token>/ and sends it to the
 * server as a browser on the page would, with the page's Origin.
 */
export function pageFetch(web: WebServer): PageFetch {
  return async (url, init = {}) => {
    const reply = await send(web.server, web.port, `${basePath(web)}${url}`, {
      method: init.method ?? "GET",
      headers: { origin: `http://127.0.0.1:${String(web.port)}`, ...init.headers },
      ...(init.body !== undefined ? { body: init.body } : {}),
    });
    return new Response(reply.body, { status: reply.status });
  };
}

/** A tab the fake window opened: where it went, and whether it was closed. */
export interface FakeTab {
  readonly url: string;
  readonly target: string;
  opener: unknown;
  closed: boolean;
  /** Where location.replace sent the tab, or undefined. */
  navigated: string | undefined;
  readonly location: { replace(url: string): void };
  close(): void;
}

/**
 * A window for app.js with window.open only. log records "open" and every page fetch in
 * order, so a test can check that the tab opens before the link is fetched. blocked makes
 * open return null, as a pop-up blocker does.
 */
export function fakeWindow(options: { readonly blocked?: boolean } = {}): {
  readonly window: unknown;
  readonly tabs: FakeTab[];
  readonly log: string[];
  /** Wraps a fetch so its calls go to log as "fetch <url>". */
  logged(fetch: PageFetch): PageFetch;
} {
  const tabs: FakeTab[] = [];
  const log: string[] = [];
  const window = {
    open(url: string, target: string): FakeTab | null {
      log.push("open");
      if (options.blocked === true) return null;
      const tab: FakeTab = {
        url,
        target,
        opener: window,
        closed: false,
        navigated: undefined,
        location: {
          replace(next: string) {
            tab.navigated = next;
          },
        },
        close() {
          tab.closed = true;
        },
      };
      tabs.push(tab);
      return tab;
    },
  };
  return {
    window,
    tabs,
    log,
    logged(fetch: PageFetch): PageFetch {
      return (url, init) => {
        log.push(`fetch ${url}`);
        return fetch(url, init);
      };
    },
  };
}
