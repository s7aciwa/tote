/**
 * Loopback handoff page (T-07b item 2b). The MCP host model never sees a continue_url, so
 * the buyer gets the checkout through this page instead:
 * - start_checkout and build_cart results carry http://127.0.0.1:<port>/handoff/<token>,
 *   where token is 32 random bytes in base64url, bound to one HandoffRef, single use and
 *   valid for 15 minutes;
 * - GET shows a minimal HTML page (no external assets, CSP default-src 'none') with the shop
 *   name and one button. It never contains the continue_url;
 * - only a POST from that page (Origin http://127.0.0.1:<port>, same token) answers with a
 *   303 redirect to the continue_url, once. The URL is only ever in that Location header.
 * Requests whose Host header is not this loopback port are refused (as the MCP HTTP server
 * does, T-07). Nothing here logs a token or a URL.
 *
 * Residual risk: a host model with shell access can reach loopback too. This channel keeps
 * the link out of the model context and transcripts; it does not defeat a compromised host.
 */
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { HandoffRef, HandoffVault, ShopDomain } from "@tote/core";
import { McpServerError } from "./errors.js";

/** How long a handoff link works. */
export const HANDOFF_TTL_MS = 15 * 60 * 1000;

/** Most open handoff links at once. Expired and used ones are dropped first. */
export const MAX_HANDOFF_LINKS = 256;

/** 32 random bytes in base64url, without padding. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
} as const;

/** The running handoff page. */
export interface HandoffPage {
  /** The port it listens on, on 127.0.0.1. */
  readonly port: number;
  /** The node:http server. Tests hand it in-process connections. */
  readonly server: Server;
  /**
   * A one-time link for the buyer to open the handoff's continue_url, or undefined when the
   * vault does not hold the handoff.
   */
  offer(handoff: HandoffRef, shop: ShopDomain): string | undefined;
  close(): Promise<void>;
}

/** Options for startHandoffPage. */
export interface HandoffPageOptions {
  readonly vault: HandoffVault;
  /** Test seam: milliseconds since the epoch. Default Date.now. */
  readonly now?: () => number;
}

interface Link {
  readonly handoff: HandoffRef;
  readonly shop: ShopDomain;
  readonly expiresAt: number;
  used: boolean;
}

/** HTML text escape for the shop name. ShopDomain is already a plain host name. */
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function page(shop: ShopDomain): string {
  const name = escapeHtml(shop);
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><title>Tote checkout handoff</title></head>',
    "<body>",
    `<h1>Continue at ${name}</h1>`,
    "<p>This opens the merchant's checkout. You finish and pay there. Tote never pays.</p>",
    '<form method="post"><button type="submit">Open the checkout</button></form>',
    "</body></html>",
  ].join("\n");
}

function send(res: ServerResponse, status: number, body = ""): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "content-type": body === "" ? "text/plain; charset=utf-8" : "text/html; charset=utf-8",
  });
  res.end(body);
}

/** Starts the handoff page on 127.0.0.1, on a free port the system picks. */
export async function startHandoffPage(options: HandoffPageOptions): Promise<HandoffPage> {
  const now = options.now ?? Date.now;
  const links = new Map<string, Link>();
  let port = 0;

  const prune = (): void => {
    const time = now();
    for (const [token, link] of links) {
      if (link.used || link.expiresAt <= time) links.delete(token);
    }
    // Still full: the oldest links go first (Map keeps insertion order).
    while (links.size >= MAX_HANDOFF_LINKS) {
      const oldest = links.keys().next();
      if (oldest.done === true) break;
      links.delete(oldest.value);
    }
  };

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const host = req.headers.host?.toLowerCase();
    if (host !== `127.0.0.1:${String(port)}` && host !== `localhost:${String(port)}`) {
      send(res, 403);
      return;
    }
    const match = /^\/handoff\/([^/?#]+)$/.exec(req.url ?? "");
    const token = match?.[1];
    if (token === undefined || !TOKEN.test(token)) {
      send(res, 404);
      return;
    }
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("allow", "GET, POST");
      send(res, 405);
      return;
    }
    const link = links.get(token);
    if (link === undefined) {
      send(res, 404);
      return;
    }
    if (link.used || link.expiresAt <= now()) {
      links.delete(token);
      send(res, 410);
      return;
    }
    if (req.method === "GET") {
      send(res, 200, page(link.shop));
      return;
    }
    // POST: only from the page itself.
    if (req.headers.origin !== `http://127.0.0.1:${String(port)}`) {
      send(res, 403);
      return;
    }
    const url = options.vault.resolve(link.handoff);
    link.used = true;
    links.delete(token);
    if (url === undefined) {
      send(res, 410);
      return;
    }
    res.writeHead(303, { ...SECURITY_HEADERS, location: url.reveal() });
    res.end();
  };

  const server: Server = createServer((req, res) => {
    // The body of a form POST is not needed; read and drop it so the socket stays healthy.
    req.resume();
    try {
      handle(req, res);
    } catch {
      if (!res.headersSent) send(res, 500);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", () => {
      reject(new McpServerError("listen_failed"));
    });
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address: AddressInfo | string | null = server.address();
  port = typeof address === "object" && address !== null ? address.port : 0;

  return {
    port,
    server,
    offer(handoff, shop) {
      if (options.vault.resolve(handoff) === undefined) return undefined;
      prune();
      const token = randomBytes(32).toString("base64url");
      links.set(token, { handoff, shop, expiresAt: now() + HANDOFF_TTL_MS, used: false });
      return `http://127.0.0.1:${String(port)}/handoff/${token}`;
    },
    close() {
      links.clear();
      return new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}
