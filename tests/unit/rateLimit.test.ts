import { describe, expect, it } from "vitest";
import { KeyedRateLimiter, TokenBucket } from "../../server/src/rateLimit.ts";

describe("TokenBucket", () => {
  it("allows a burst then refills over time", () => {
    let now = 0;
    const bucket = new TokenBucket(2, 1, () => now);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(false);
    now += 1000;
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(false);
  });

  it("never exceeds capacity after idle time", () => {
    let now = 0;
    const bucket = new TokenBucket(1, 10, () => now);
    now += 60_000;
    expect(bucket.tryRemove()).toBe(true);
    expect(bucket.tryRemove()).toBe(false);
  });
});

describe("KeyedRateLimiter", () => {
  it("limits each key independently", () => {
    const limiter = new KeyedRateLimiter(1, 0);
    expect(limiter.allow("a")).toBe(true);
    expect(limiter.allow("a")).toBe(false);
    expect(limiter.allow("b")).toBe(true);
  });
});
