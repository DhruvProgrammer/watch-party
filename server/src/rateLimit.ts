/** Token bucket: `capacity` burst, refilled at `refillPerSecond`. */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    private readonly clock: () => number = Date.now,
  ) {
    this.tokens = capacity;
    this.last = clock();
  }

  tryRemove(count = 1): boolean {
    const now = this.clock();
    const elapsed = Math.max(0, now - this.last) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSecond);
    this.last = now;
    if (this.tokens < count) return false;
    this.tokens -= count;
    return true;
  }
}

/** Buckets keyed by IP or socket id, pruned lazily so a long-lived process cannot grow forever. */
export class KeyedRateLimiter {
  private readonly buckets = new Map<string, TokenBucket>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSecond: number,
    private readonly maxKeys = 10_000,
  ) {}

  allow(key: string): boolean {
    if (this.buckets.size > this.maxKeys) {
      // Prune the oldest keys instead of clearing everyone's budget.
      const excess = Math.max(1, Math.ceil(this.maxKeys * 0.1));
      let removed = 0;
      for (const existing of this.buckets.keys()) {
        this.buckets.delete(existing);
        removed += 1;
        if (removed >= excess) break;
      }
    }
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = new TokenBucket(this.capacity, this.refillPerSecond);
      this.buckets.set(key, bucket);
    }
    return bucket.tryRemove();
  }
}
