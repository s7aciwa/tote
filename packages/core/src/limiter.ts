import type { Clock } from "./clock.js";

/**
 * Token bucket. Calls wait for a token; they are never dropped. Acquisitions are served in
 * call order (ADR-001 decision 4).
 */
export class TokenBucket {
  readonly #capacity: number;
  readonly #refillPerSecond: number;
  readonly #clock: Clock;
  #tokens: number;
  #updatedAt: number;
  #queue: Promise<void> = Promise.resolve();

  constructor(capacity: number, refillPerSecond: number, clock: Clock) {
    this.#capacity = capacity;
    this.#refillPerSecond = refillPerSecond;
    this.#clock = clock;
    this.#tokens = capacity;
    this.#updatedAt = clock.now();
  }

  /** Waits until a token is available and takes it. */
  acquire(signal?: AbortSignal): Promise<void> {
    const next = this.#queue.then(() => this.#take(signal));
    this.#queue = next.catch(() => undefined);
    return next;
  }

  #refill(): void {
    const now = this.#clock.now();
    const elapsed = Math.max(0, now - this.#updatedAt);
    this.#tokens = Math.min(
      this.#capacity,
      this.#tokens + (elapsed * this.#refillPerSecond) / 1000,
    );
    this.#updatedAt = now;
  }

  async #take(signal: AbortSignal | undefined): Promise<void> {
    this.#refill();
    while (this.#tokens < 1) {
      const waitMs = Math.ceil(((1 - this.#tokens) * 1000) / this.#refillPerSecond);
      await this.#clock.sleep(waitMs, signal);
      this.#refill();
    }
    this.#tokens -= 1;
  }
}

/** Global Catalog quota for Token and Signed clients: 5 requests per second per client id. */
export const AUTHENTICATED_CATALOG_RATE = { capacity: 5, perSecond: 5 } as const;
/** Tote's own cap for the shared anonymous pool: 1 request per second per process. */
export const ANONYMOUS_CATALOG_RATE = { capacity: 1, perSecond: 1 } as const;

/** Process-wide buckets keyed by tier and client id. */
export class LimiterRegistry {
  readonly #buckets = new Map<string, TokenBucket>();

  /** The bucket for the key, created on first use. */
  bucket(key: string, rate: { capacity: number; perSecond: number }, clock: Clock): TokenBucket {
    let bucket = this.#buckets.get(key);
    if (bucket === undefined) {
      bucket = new TokenBucket(rate.capacity, rate.perSecond, clock);
      this.#buckets.set(key, bucket);
    }
    return bucket;
  }
}

/** The registry shared by every client in this process. */
export const processLimiters = new LimiterRegistry();

/** Counting semaphore. */
class Semaphore {
  #available: number;
  readonly #waiters: (() => void)[] = [];

  constructor(size: number) {
    this.#available = size;
  }

  /**
   * Waits for a slot and returns its release. When the signal aborts while waiting, the
   * waiter leaves the queue and the promise rejects with the signal's reason.
   */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (this.#available > 0) {
      this.#available -= 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        const abortReason = (): Error =>
          signal?.reason instanceof Error ? signal.reason : new Error("aborted");
        if (signal?.aborted === true) {
          reject(abortReason());
          return;
        }
        const onAbort = (): void => {
          const index = this.#waiters.indexOf(waiter);
          if (index !== -1) this.#waiters.splice(index, 1);
          reject(abortReason());
        };
        const waiter = (): void => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        this.#waiters.push(waiter);
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.#waiters.shift();
      if (next !== undefined) next();
      else this.#available += 1;
    };
  }
}

/** Reads in flight per shop at most. Tote's own choice, not a Shopify quota. */
export const SHOP_READ_CONCURRENCY = 2;

/**
 * Per-shop gate for shop endpoints: no fixed budget, a "blocked until" time set from each
 * 429 Retry-After, and at most two concurrent reads (ADR-001 decision 4).
 */
export class ShopGate {
  readonly #blockedUntil = new Map<string, number>();
  readonly #reads = new Map<string, Semaphore>();
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Records a Retry-After for the shop. Other calls to that shop wait until then. */
  block(shop: string, untilMs: number): void {
    const current = this.#blockedUntil.get(shop) ?? 0;
    this.#blockedUntil.set(shop, Math.max(current, untilMs));
  }

  /**
   * Waits for the shop's Retry-After block to pass, without taking a read slot. Mutations
   * use this: they are serialized per cart or checkout id instead (ADR-001 decision 4).
   */
  async waitForBlock(shop: string, signal?: AbortSignal): Promise<void> {
    const waitMs = (this.#blockedUntil.get(shop) ?? 0) - this.#clock.now();
    if (waitMs > 0) await this.#clock.sleep(waitMs, signal);
  }

  /** Waits for the shop's block to pass and a read slot, and returns the slot's release. */
  async enterRead(shop: string, signal?: AbortSignal): Promise<() => void> {
    let semaphore = this.#reads.get(shop);
    if (semaphore === undefined) {
      semaphore = new Semaphore(SHOP_READ_CONCURRENCY);
      this.#reads.set(shop, semaphore);
    }
    const release = await semaphore.acquire(signal);
    try {
      const waitMs = (this.#blockedUntil.get(shop) ?? 0) - this.#clock.now();
      if (waitMs > 0) await this.#clock.sleep(waitMs, signal);
    } catch (error) {
      release();
      throw error;
    }
    return release;
  }
}
