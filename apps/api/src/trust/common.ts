// Shared helpers for the Slice 5.3 services: hashing, staff roles, restrictions, audit, history, aggregate metrics.
import { createHash, randomBytes } from 'node:crypto';
import type { PgQueryable } from '../graph/pgStore.ts';
import { noopLogger, errFields, type Logger } from '../introductions/logger.ts';
import { asStr, fail, isUuid, sqlState, withTx, type Out, type SocialPool } from '../social/db.ts';

export const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');
/** 256-bit random value shown to its recipient once; only sha256(token) is stored. */
export const newToken = (): string => randomBytes(32).toString('base64url');
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const iso = (v: unknown): string | null => (v === null || v === undefined ? null : (v instanceof Date ? v : new Date(String(v))).toISOString());
export const optStr = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export type StaffRole = 'admin' | 'moderator' | 'identity_reviewer' | 'analyst' | 'verification_reviewer';
export async function staffRoles(c: PgQueryable, userId: string): Promise<StaffRole[]> {
  const { rows } = await c.query(`SELECT role FROM staff_roles WHERE user_id = $1 ORDER BY role`, [userId]);
  return rows.map((r) => asStr(r.role) as StaffRole);
}
/** `admin` implies every other staff role. */
export async function hasRole(c: PgQueryable, userId: string, ...roles: StaffRole[]): Promise<boolean> {
  const mine = await staffRoles(c, userId);
  return mine.includes('admin') || roles.some((r) => mine.includes(r));
}

export type RestrictionKind = 'restrict_profile' | 'suspend_temporary' | 'suspend_introductions' | 'suspend_permanent';
export const NO_INTRO_KINDS: RestrictionKind[] = ['suspend_temporary', 'suspend_permanent', 'suspend_introductions'];
export const HIDDEN_KINDS: RestrictionKind[] = ['suspend_temporary', 'suspend_permanent', 'restrict_profile'];
export async function hasRestriction(c: PgQueryable, userId: string, kinds: RestrictionKind[]): Promise<boolean> {
  const { rows } = await c.query(`SELECT wcim_has_restriction($1::uuid, $2::text[]) AS r`, [userId, kinds]);
  return rows[0]?.r === true;
}

export async function isContactVerified(c: PgQueryable, userId: string): Promise<boolean> {
  const { rows } = await c.query(
    `SELECT 1 FROM contact_verifications v JOIN users u ON u.id = v.user_id
      WHERE v.user_id = $1 AND v.channel = 'email' AND v.value_hash = encode(sha256(convert_to(u.email, 'UTF8')), 'hex')`, [userId]);
  return rows.length > 0;
}

export async function trustAudit(c: PgQueryable, type: string, actorId: string | null, subjectType: string, subjectId: string | null, metadata: Record<string, string | number | boolean | null> = {}): Promise<void> {
  await c.query(`INSERT INTO trust_audit_events (event_type, actor_id, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [type, actorId, subjectType, subjectId, JSON.stringify(metadata)]);
}

export async function verificationEvent(c: PgQueryable, e: { userId: string; dimension: 'contact' | 'identity' | 'live' | 'photo' | 'age'; subjectId?: string | null; event: string; from?: string | null; to: string; actorId: string | null; reason?: string | null }): Promise<void> {
  await c.query(`INSERT INTO verification_events (user_id, dimension, subject_id, event, from_status, to_status, actor_id, reason_code) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [e.userId, e.dimension, e.subjectId ?? null, e.event, e.from ?? null, e.to, e.actorId, e.reason ?? null]);
}

/** Aggregate counter: a day and a name, never who or what. */
export async function metric(c: PgQueryable, name: string, by = 1): Promise<void> {
  await c.query(`INSERT INTO metric_daily (day, metric, n) VALUES (current_date, $1, $2) ON CONFLICT (day, metric) DO UPDATE SET n = metric_daily.n + EXCLUDED.n`, [name, by]);
}

/** Free-text fields that describe someone who has NOT joined must not carry their contact details. */
export function containsContactDetails(s: string): boolean {
  const t = s.normalize('NFKC');
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(t) || /\b(?:https?:\/\/|www\.)\S+/i.test(t) || /\b[a-z0-9-]+\s*(?:\(at\)|\[at\])\s*[a-z0-9-]+/i.test(t)) return true;
  return (t.match(/\+?\d(?:[\s().-]{0,2}\d){6,}/g) ?? []).length > 0; // 7+ digits in a phone-like run
}

/** Base class: pool + logger + "any unexpected error is INTERNAL, logged without values". */
export class BaseService {
  protected readonly pool: SocialPool;
  protected readonly log: Logger;
  constructor(pool: SocialPool, logger?: Logger) { this.pool = pool; this.log = logger ?? noopLogger; }
  protected async guard<T>(event: string, fn: () => Promise<Out<T>>, onUnique: Out<T> = fail('ALREADY_EXISTS')): Promise<Out<T>> {
    try { return await fn(); } catch (e) {
      if (sqlState(e) === '23505') return onUnique;
      this.log.error(`${event}.error`, errFields(e)); return fail('INTERNAL');
    }
  }
  /** guard + one transaction. */
  protected tx<T>(event: string, fn: (c: PgQueryable) => Promise<Out<T>>, onUnique?: Out<T>): Promise<Out<T>> {
    return this.guard(event, () => withTx<Out<T>>(this.pool, fn), onUnique);
  }
}
export const validIds = (...ids: unknown[]): boolean => ids.every(isUuid);
