import { describe, expect, it } from "vitest";
import { LimiterRegistry, ShopGate, TokenBucket } from "../src/limiter.js";
import { FakeClock, rejection } from "./helpers.js";

describe("token bucket", () => {
  it("lets a burst of 5 through, then paces at 5 per second", async () => {
    const clock = new FakeClock();
    const bucket = new TokenBucket(5, 5, clock);
    const start = clock.now();
    for (let i = 0; i < 5; i += 1) await bucket.acquire();
    expect(clock.now()).toBe(start);
    for (let i = 0; i < 10; i += 1) await bucket.acquire();
    expect(clock.now() - start).toBe(2000);
  });

  it("paces the anonymous bucket at 1 per second", async () => {
    const clock = new FakeClock();
    const bucket = new TokenBucket(1, 1, clock);
    const start = clock.now();
    for (let i = 0; i < 4; i += 1) await bucket.acquire();
    expect(clock.now() - start).toBe(3000);
  });

  it("serves concurrent waiters in order without dropping any", async () => {
    const clock = new FakeClock();
    const bucket = new TokenBucket(1, 1, clock);
    const order: number[] = [];
    await Promise.all([0, 1, 2].map((i) => bucket.acquire().then(() => order.push(i))));
    expect(order).toEqual([0, 1, 2]);
  });

  it("shares one bucket per key in a registry", () => {
    const clock = new FakeClock();
    const registry = new LimiterRegistry();
    const rate = { capacity: 5, perSecond: 5 };
    expect(registry.bucket("token:a", rate, clock)).toBe(registry.bucket("token:a", rate, clock));
    expect(registry.bucket("token:a", rate, clock)).not.toBe(
      registry.bucket("token:b", rate, clock),
    );
  });
});

describe("shop gate", () => {
  it("waits until a Retry-After block passes", async () => {
    const clock = new FakeClock();
    const gate = new ShopGate(clock);
    gate.block("example.myshopify.com", clock.now() + 3000);
    const release = await gate.enterRead("example.myshopify.com");
    release();
    expect(clock.sleeps).toEqual([3000]);
    const other = await gate.enterRead("other.myshopify.com");
    other();
    expect(clock.sleeps).toEqual([3000]);
  });

  it("allows two concurrent reads per shop", async () => {
    const gate = new ShopGate(new FakeClock());
    const first = await gate.enterRead("s.myshopify.com");
    const second = await gate.enterRead("s.myshopify.com");
    let thirdIn = false;
    const third = gate.enterRead("s.myshopify.com").then((release) => {
      thirdIn = true;
      return release;
    });
    await Promise.resolve();
    expect(thirdIn).toBe(false);
    first();
    (await third)();
    expect(thirdIn).toBe(true);
    second();
  });

  it("lets a caller waiting for a read slot abort, and keeps the queue intact", async () => {
    const gate = new ShopGate(new FakeClock());
    const first = await gate.enterRead("s.myshopify.com");
    const second = await gate.enterRead("s.myshopify.com");
    const controller = new AbortController();
    const aborted = gate.enterRead("s.myshopify.com", controller.signal);
    let fourthIn = false;
    const fourth = gate.enterRead("s.myshopify.com").then((release) => {
      fourthIn = true;
      return release;
    });
    controller.abort(new Error("caller gave up"));
    expect(await rejection(aborted)).toMatchObject({ message: "caller gave up" });
    first();
    (await fourth)();
    expect(fourthIn).toBe(true);
    second();
    const already = new AbortController();
    already.abort(new Error("already"));
    const a = await gate.enterRead("t.myshopify.com");
    const b = await gate.enterRead("t.myshopify.com");
    expect(await rejection(gate.enterRead("t.myshopify.com", already.signal))).toMatchObject({
      message: "already",
    });
    a();
    b();
  });
});
