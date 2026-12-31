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
/** Trust v2 (0058 to 0065). A constraint is as necessary as a column: without the newest one the first tilted picture or driving licence fails inside a request. */
export const TRUST_COLUMNS: Array<[string, string, string]> = [
  ['0058_trust_checks', 'trust_checks', 'age_hold'], ['0058_trust_checks', 'live_sessions', 'frame_hashes'], ['0058_trust_checks', 'case_files', 'key_version'], ['0058_trust_checks', 'document_prints', 'approved'], ['0058_trust_checks', 'photo_prints', 'dhash'], ['0058_trust_checks', 'integrity_signals', 'seen_at'], ['0058_trust_checks', 'profile_gender', 'shown'],
  ['0059_live_person', 'review_cases', 'member_note'], ['0060_app_feedback', 'app_feedback', 'stars'], ['0061_passport_chip', 'chip_trust_lists', 'signer_sha256'], ['0061_passport_chip', 'chip_trust', 'der'], ['0062_document_tilt', 'chip_crl', 'key_sha256'], ['0062_document_tilt', 'chip_revoked', 'serial'], ['0063_chip_updates', 'chip_updates', 'tried_at'],
  ['0064_more_documents', 'review_cases', 'issuing_country'], ['0065_picture_source', 'case_files', 'source'], ['0065_picture_source', 'case_files', 'facts'], ['0065_picture_source', 'case_files', 'received_at'],
];
/** Conversations (0066). */
export const BRIDGE_COLUMNS: Array<[string, string, string]> = ['conversations', 'conversation_participants', 'messages', 'activity_proposals', 'activity_confirmations', 'chat_closures', 'report_messages']
  .map((t) => ['0066_bridge', t, t === 'conversations' ? 'introduced_at' : t === 'activity_proposals' ? 'decided_by' : t === 'conversation_participants' ? 'cleared_before_id' : t === 'messages' ? 'client_id' : t === 'activity_confirmations' ? 'met' : t === 'chat_closures' ? 'closed_at' : 'body']);
/** Constraint, and a value its newest version names. */
export const CONSTRAINTS: Array<[string, string, string]> = [
  ['0058_trust_checks', 'age_verified_needs_review', 'document_review'], ['0058_trust_checks', 'photo_verified_needs_photo', 'photo_sha256'], ['0058_trust_checks', 'identity_checks_method_check', 'document_photo_review'], ['0058_trust_checks', 'outbox_requestless_events', 'check_waiting'],
  ['0059_live_person', 'trust_checks_dimension_check', 'live'], ['0059_live_person', 'live_verified_needs_session', 'live_session'], ['0059_live_person', 'verification_events_dimension_check', 'live'], ['0061_passport_chip', 'integrity_signals_kind_check', 'chip_changed'], ['0062_document_tilt', 'case_files_kind_check', 'tilt_3'],
  ['0064_more_documents', 'review_cases_doc_type_check', 'travel_document'], ['0065_picture_source', 'case_files_source_check', 'gallery_import'], ['0065_picture_source', 'case_files_facts_check', '1000'],
];
/** Triggers that keep a promise by themselves: pictures go when a case ends, "verified" comes only from work in progress, a new photo ends the match. Name, and what the newest version of its function says. */
export const TRIGGERS: Array<[string, string, string]> = [['0064_more_documents', 'review_cases_closed', "- 'dates'"], ['0058_trust_checks', 'trust_checks_guard', 'cannot become verified'], ['0058_trust_checks', 'user_avatars_photo_changed', 'photo_changed'], ['0058_trust_checks', 'user_avatars_photo_removed', 'photo_changed']];
/** Nobody but the API's own role may read these. */
const PRIVATE_TABLES = ['trust_checks', 'live_sessions', 'review_cases', 'case_files', 'document_prints', 'photo_prints', 'integrity_signals', 'profile_gender'];
const INDEXES: Array<[string, string]> = [['0052_email_delivery', 'outbox_welcome_once'], ['0053_connections_and_introductions', 'outbox_connection_event_once'], ['0058_trust_checks', 'document_prints_one_approved'], ['0058_trust_checks', 'review_cases_one_open'], ['0058_trust_checks', 'live_sessions_one_open']];

export async function checkCoreSchema(db: Q): Promise<MissingObject[]> {
  const missing: MissingObject[] = [];
  const tbl = new Set((await db.query(`SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace`)).rows.map((r) => String(r.relname)));
  for (const [m, t] of TABLES) if (!tbl.has(t)) missing.push({ migration: m, object: `table ${t}` });
  const cols = new Set((await db.query(`SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = 'public'`)).rows.map((r) => String(r.c)));
  for (const [m, t, c] of [...COLUMNS, ...TRUST_COLUMNS, ...BRIDGE_COLUMNS]) if (!cols.has(`${t}.${c}`)) missing.push({ migration: m, object: `column ${t}.${c}` });
  const idx = new Set((await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`)).rows.map((r) => String(r.indexname)));
  for (const [m, i] of INDEXES) if (!idx.has(i)) missing.push({ migration: m, object: `index ${i}` });
  const cons = new Map((await db.query(`SELECT conname, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = ANY($1::text[])`, [CONSTRAINTS.map((x) => x[1])])).rows.map((r) => [String(r.conname), String(r.d)]));
  for (const [m, n, has] of CONSTRAINTS) if (!cons.get(n)?.includes(has)) missing.push({ migration: m, object: `constraint ${n}` });
  const trg = new Map((await db.query(`SELECT t.tgname, p.prosrc FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_proc p ON p.oid = t.tgfoid WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal AND t.tgenabled <> 'D' AND t.tgname = ANY($1::text[])`, [TRIGGERS.map((x) => x[1])])).rows.map((r) => [String(r.tgname), String(r.prosrc)]));
  for (const [m, n, says] of TRIGGERS) if (!trg.get(n)?.includes(says)) missing.push({ migration: m, object: `trigger ${n}` });
  const open = (await db.query(`SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND NOT relrowsecurity AND relname = ANY($1::text[])`, [PRIVATE_TABLES])).rows;
  for (const r of open) missing.push({ migration: '0058_trust_checks', object: `row level security on ${String(r.relname)}` });
  const chat = (await db.query(`SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND NOT relrowsecurity AND relname = ANY($1::text[])`, [BRIDGE_COLUMNS.map((x) => x[1])])).rows;
  for (const r of chat) missing.push({ migration: '0066_bridge', object: `row level security on ${String(r.relname)}` });
  return missing;
}
