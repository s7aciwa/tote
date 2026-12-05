import { randomBytes } from "node:crypto";
import type { ContinueUrl, HandoffRef, HandoffVault, ShopDomain } from "./index.js";

/** Random bytes per ref: 128 bits, so a guessed ref matches with negligible probability. */
const REF_BYTES = 16;
/**
 * Most continue_url values one vault holds (T-04 review item 6). When full, the entry put or
 * resolved longest ago is dropped and its ref stops resolving. Create one vault per session
 * to keep sessions apart.
 */
export const MAX_HANDOFFS = 1000;

interface Entry {
  readonly url: ContinueUrl;
  readonly shop: ShopDomain;
  readonly source: "cart" | "checkout";
}

/**
 * In-memory HandoffVault (ADR-001 decision 2). Refs come from node:crypto randomBytes,
 * never from Math.random or a client's random seam, and hold nothing of the URL or shop.
 * Nothing is persisted; entries live as long as the vault object, at most MAX_HANDOFFS of them.
 */
export class MemoryHandoffVault implements HandoffVault {
  readonly #entries = new Map<string, Entry>();

  put(url: ContinueUrl, shop: ShopDomain, source: "cart" | "checkout"): HandoffRef {
    if (this.#entries.size >= MAX_HANDOFFS) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    let ref: string;
    do {
      ref = `handoff_${randomBytes(REF_BYTES).toString("base64url")}`;
    } while (this.#entries.has(ref));
    this.#entries.set(ref, { url, shop, source });
    return ref as HandoffRef;
  }

  resolve(ref: HandoffRef): ContinueUrl | undefined {
    if (typeof ref !== "string") return undefined;
    const entry = this.#entries.get(ref);
    if (entry === undefined) return undefined;
    this.#entries.delete(ref);
    this.#entries.set(ref, entry);
    return entry.url;
  }

  toJSON(): string {
    return "[handoff vault]";
  }
}
