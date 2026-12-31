// Database readiness probe. /healthz stays DB-free (so a hiccup never makes the host restart the API);
// this tells an operator whether the API can actually use its database, and why not.
import type { PgQueryable } from '../graph/pgStore.ts';
import { classifyDbError } from '../introductions/logger.ts';
import type { DbFailure } from '../introductions/logger.ts';

import { checkCoreSchema } from './coreSchema.ts';
export type DbProbe = { ok: true } | { ok: false; reason: DbFailure; code: string | null; missing?: string[] };
let coreOkUntil = 0; // a passing schema check is trusted for a minute; a failing one is re-checked every time
export function resetCoreSchemaCache(): void { coreOkUntil = 0; }
export const REQUIRED_TABLES = ['users', 'user_credentials', 'auth_sessions', 'oauth_identities', 'relationships', 'introduction_requests',
  'rate_limit_buckets', 'account_restrictions', 'staff_roles', 'offnet_requests', 'invite_links', 'user_avatars', 'policy_acceptances', 'user_contacts',
  'auth_codes', 'passkeys', 'webauthn_challenges', 'people_finding', 'nearby_presence', 'profile_discovery', 'notification_prefs'] as const; // 0011, 0013, 0015, 0017, 0019, 0021, 0022, then 0023

export async function probeDb(db: PgQueryable): Promise<DbProbe> {
  try {
    const { rows } = await db.query(`SELECT t, to_regclass('public.' || t) IS NOT NULL AS present FROM unnest($1::text[]) AS t`, [[...REQUIRED_TABLES]]);
    if (rows.length !== REQUIRED_TABLES.length || rows.some((r) => r.present !== true)) return { ok: false, reason: 'schema', code: null };
    if (Date.now() >= coreOkUntil) {
      const missing = await checkCoreSchema(db);
      if (missing.length) return { ok: false, reason: 'schema', code: null, missing: missing.map((m) => `${m.migration}: ${m.object}`) };
      coreOkUntil = Date.now() + 60_000;
    }
    return { ok: true };
  } catch (e) {
    const code = (e as { code?: unknown } | null)?.code;
    return { ok: false, reason: classifyDbError(e), code: typeof code === 'string' ? code : null };
  }
}

export const DB_HINTS: Record<DbFailure, string> = {
  unreachable: 'API cannot reach the database host. On Render use the Supabase SESSION POOLER string (host *.pooler.supabase.com), not db.<ref>.supabase.co (IPv6 only).',
  timeout: 'Database connection timed out. Check host/port in DATABASE_URL, and that the Supabase project is not paused.',
  tls: 'TLS mismatch with the database. Set DATABASE_SSL=no-verify (encrypted, certificate not verified) or DATABASE_SSL=verify with NODE_EXTRA_CA_CERTS pointing at the Supabase CA.',
  auth: 'Database rejected the login. Check the password (URL-encode special characters) and, for the pooler, that the user is postgres.<project-ref>.',
  database: 'Database name not found. Supabase uses /postgres at the end of DATABASE_URL.',
  schema: 'Connected, but tables are missing. Apply the files in database/migrations in order (SQL editor); see SETUP.md.',
  other: 'Unexpected database error; see errCode in this log line.',
};
