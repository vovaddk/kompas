/** Маркерне відро: обмежує частоту записів, під час шторму дає 429 + Retry-After. */
export class TokenBucket {
  private tokens: number;
  private last: number;
  constructor(
    private readonly ratePerSec: number,
    private readonly burst: number,
    private readonly now: () => number = Date.now,
  ) {
    this.tokens = burst;
    this.last = now();
  }

  /** 0 — дозволено, інакше кількість секунд до наступної спроби. */
  take(): number {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.ratePerSec);
    this.last = t;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return 0;
    }
    return Math.max(1, Math.ceil((1 - this.tokens) / this.ratePerSec));
  }
}

export class KeyedLimiter {
  private buckets = new Map<string, { b: TokenBucket; seen: number }>();
  constructor(
    private readonly rate: number,
    private readonly burst: number,
  ) {}

  take(key: string): number {
    let e = this.buckets.get(key);
    if (!e) {
      if (this.buckets.size > 5000) this.sweep();
      e = { b: new TokenBucket(this.rate, this.burst), seen: 0 };
      this.buckets.set(key, e);
    }
    e.seen = Date.now();
    return e.b.take();
  }

  private sweep() {
    const old = Date.now() - 120_000;
    for (const [k, v] of this.buckets) if (v.seen < old) this.buckets.delete(k);
  }
}
