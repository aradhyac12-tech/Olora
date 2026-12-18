// Rate limiting. `RateLimiter` is the in-process implementation (tests and single-process development). Production uses
// PgRateLimiter (pgRateLimit.ts) so that every API instance enforces one shared ceiling; main.ts wires it.
export interface RateDecision { ok: boolean; retryAfterMs: number }

export interface LimiterPort {
  hit(key: string, max: number, windowMs: number): RateDecision | Promise<RateDecision>;
  blocked(key: string, max: number): boolean | Promise<boolean>;
}

export class RateLimiter implements LimiterPort {
  private readonly buckets = new Map<string, { n: number; resetAt: number }>();
  private readonly now: () => number;
  constructor(now: () => number = () => Date.now()) { this.now = now; }

  /** Count one event for `key`. ok=false once more than `max` events happened in the current `windowMs` window. */
  hit(key: string, max: number, windowMs: number): RateDecision {
    const t = this.now();
    if (this.buckets.size > 50_000) this.prune(t);
    const b = this.buckets.get(key);
    if (!b || b.resetAt <= t) { this.buckets.set(key, { n: 1, resetAt: t + windowMs }); return { ok: max >= 1, retryAfterMs: 0 }; }
    b.n++;
    return b.n <= max ? { ok: true, retryAfterMs: 0 } : { ok: false, retryAfterMs: b.resetAt - t };
  }
  /** Read-only: is `key` already over `max`? (for lockouts that only COUNT failures) */
  blocked(key: string, max: number): boolean {
    const b = this.buckets.get(key);
    return !!b && b.resetAt > this.now() && b.n >= max;
  }
  private prune(t: number): void { for (const [k, b] of this.buckets) if (b.resetAt <= t) this.buckets.delete(k); }
  get size(): number { return this.buckets.size; }
}

export interface Limits {
  /** state-changing relationship calls, per user per minute */ mutateUser: number;
  /** username lookups (lookup / search / connection request / intro by username), per user per minute */ lookupUser: number;
  /** same, per client IP per minute */ lookupIp: number;
  /** FAILED lookups tolerated per user and per IP per 15 minutes before the caller is locked out (stops username enumeration) */ lookupFailUser: number; lookupFailIp: number;
  /** connection requests per user per hour */ requestUser: number;
  /** Instagram verification starts per user per hour */ instagramStart: number;
  /** block/report/identity calls per user per minute */ safetyUser: number;
}
export const DEFAULT_LIMITS: Limits = { mutateUser: 60, lookupUser: 30, lookupIp: 90, lookupFailUser: 15, lookupFailIp: 60, requestUser: 20, instagramStart: 10, safetyUser: 20 };
