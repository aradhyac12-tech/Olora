// What a restricted account may still do. Runs after authentication on every /v1 request (Fastify and the test adapter share it).
import type { PgQueryable } from '../graph/pgStore.ts';

/** A suspended account keeps exactly what it needs to understand the decision, appeal it, and leave with its data. */
const SUSPENDED_ALLOW = new Set([
  'POST /v1/auth/logout', 'POST /v1/auth/logout-all', 'GET /v1/me', 'GET /v1/profile', 'GET /v1/capabilities', 'GET /v1/account/export', 'POST /v1/account/delete',
  'GET /v1/moderation/me', 'POST /v1/appeals', 'GET /v1/trust', 'GET /v1/policy', 'POST /v1/policy',
]);
/** Someone whose document says they are under 18 may also correct that: look at the check, send another document, take the live pictures. Nothing here shows another member. */
const AGE_ALLOW = [/^GET \/v1\/checks(\/documents)?$/, /^POST \/v1\/checks\/(document|document\/(cancel|again|import|camera|camera\/taken)|chip|chip\/start|live)$/, /^POST \/v1\/checks\/live\/[^/]+\/(frame|cancel)$/];
/** Starting or advancing introductions and invitations. Declining, cancelling and revoking always stay possible. */
const NO_INTRO: Array<(m: string, p: string, body: unknown) => boolean> = [
  (m, p) => m === 'POST' && p === '/v1/introductions',
  (m, p) => m === 'POST' && (p === '/v1/conversations' || /^\/v1\/conversations\/[^/]+\/proposals$/.test(p)), // nothing new with someone; existing conversations stay
  (m, p, b) => m === 'POST' && /^\/v1\/introductions\/[^/]+\/transitions$/.test(p) && String((b as { action?: unknown } | null)?.action ?? '').endsWith('_accept'),
  (m, p) => m === 'POST' && (p === '/v1/offnet' || p === '/v1/invites' || p === '/v1/connections/request'),
  (m, p) => m === 'POST' && /^\/v1\/offnet\/[^/]+\/(invite|introduce)$/.test(p),
  (m, p, b) => m === 'POST' && /^\/v1\/offnet\/[^/]+\/respond$/.test(p) && (b as { decision?: unknown } | null)?.decision === 'accept',
  (m, p, b) => m === 'POST' && p === '/v1/invites/redeem' && (b as { decision?: unknown } | null)?.decision === 'accept',
];

export type Gate = (userId: string, method: string, path: string, body: unknown) => Promise<boolean>;

/** Returns true when the request must be refused with ACCOUNT_RESTRICTED. Also records the day the account was last active (date only). */
export function restrictionGate(db: PgQueryable): Gate {
  return async (userId, method, path, body) => {
    const { rows } = await db.query(
      `WITH touch AS (UPDATE users SET last_active_on = current_date WHERE id = $1 AND last_active_on IS DISTINCT FROM current_date)
       SELECT wcim_suspended($1::uuid) AS suspended, wcim_has_restriction($1::uuid, ARRAY['suspend_introductions']) AS no_intro`, [userId]);
    const r = rows[0];
    if (r?.suspended === true) {
      if (SUSPENDED_ALLOW.has(`${method} ${path}`)) return false; if (!AGE_ALLOW.some((x) => x.test(`${method} ${path}`))) return true;
      const h = await db.query('SELECT wcim_age_held($1::uuid) AS h', [userId]).catch(() => ({ rows: [] as Array<Record<string, unknown>> })); return h.rows[0]?.h !== true;
    }
    return r?.no_intro === true && NO_INTRO.some((rule) => rule(method, path, body));
  };
}
