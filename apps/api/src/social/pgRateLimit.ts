// Fixed-window rate limits shared by every API instance, in PostgreSQL. One atomic upsert per hit; keys are stored only as SHA-256.
import { createHash } from 'node:crypto';
import type { PgQueryable } from '../graph/pgStore.ts';
import type { RateDecision } from './rateLimit.ts';

const hashKey = (k: string) => createHash('sha256').update(`rl:${k}`).digest('hex');

export class PgRateLimiter {
  private readonly db: PgQueryable;
  constructor(db: PgQueryable) { this.db = db; }

  async hit(key: string, max: number, windowMs: number): Promise<RateDecision> {
    const { rows } = await this.db.query(
      `INSERT INTO rate_limit_buckets AS b (key, n, reset_at) VALUES ($1, 1, now() + ($2::double precision * interval '1 millisecond'))
       ON CONFLICT (key) DO UPDATE SET
         n        = CASE WHEN b.reset_at <= now() THEN 1 ELSE least(b.n + 1, 1000000) END,
         reset_at = CASE WHEN b.reset_at <= now() THEN EXCLUDED.reset_at ELSE b.reset_at END
       RETURNING n, greatest(0, extract(epoch FROM (reset_at - now())) * 1000)::bigint AS wait_ms`, [hashKey(key), windowMs]);
    const ok = Number(rows[0]!.n) <= max;
    return { ok, retryAfterMs: ok ? 0 : Number(rows[0]!.wait_ms) };
  }

  /** Read-only: has `key` already used up `max`? */
  async blocked(key: string, max: number): Promise<boolean> {
    const { rows } = await this.db.query(`SELECT 1 FROM rate_limit_buckets WHERE key = $1 AND reset_at > now() AND n >= $2`, [hashKey(key), max]);
    return rows.length > 0;
  }
}
