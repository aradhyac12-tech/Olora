// Core schema guard behind /readyz. The API never runs migrations; this says EXACTLY which migration is missing instead of failing later inside a request.
// Only objects the running code cannot work without are listed. A healthy "database reachable" answer with a missing table used to look fine until a member hit it.
export type Q = { query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> };
export interface MissingObject { migration: string; object: string }

const TABLES: Array<[string, string]> = [
  ['0030_app_releases', 'app_releases'], ['0048_tap_exchange', 'tap_exchanges'], ['0050_identity_verification', 'idv_attempts'],
];
const COLUMNS: Array<[string, string, string]> = [
  ['0039_discovery_defaults', 'users', 'discovery_notice_pending'], ['0051_idv_provider_session', 'idv_attempts', 'provider_session_id'],
  ['0052_email_delivery', 'notification_outbox', 'email_outcome'], ['0052_email_delivery', 'notification_outbox', 'email_message_id'],
];
const INDEXES: Array<[string, string]> = [['0052_email_delivery', 'outbox_welcome_once'], ['0053_connections_and_introductions', 'outbox_connection_event_once']];

export async function checkCoreSchema(db: Q): Promise<MissingObject[]> {
  const missing: MissingObject[] = [];
  const tbl = new Set((await db.query(`SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace`)).rows.map((r) => String(r.relname)));
  for (const [m, t] of TABLES) if (!tbl.has(t)) missing.push({ migration: m, object: `table ${t}` });
  const cols = new Set((await db.query(`SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = 'public'`)).rows.map((r) => String(r.c)));
  for (const [m, t, c] of COLUMNS) if (!cols.has(`${t}.${c}`)) missing.push({ migration: m, object: `column ${t}.${c}` });
  const idx = new Set((await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`)).rows.map((r) => String(r.indexname)));
  for (const [m, i] of INDEXES) if (!idx.has(i)) missing.push({ migration: m, object: `index ${i}` });
  return missing;
}
