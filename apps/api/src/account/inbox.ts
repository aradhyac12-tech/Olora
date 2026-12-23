// In-app notifications, read from the same rows the introduction service writes inside each state change.
// An item carries only what happened and which request it was: no names and no message text. Opening it goes through the
// introduction API, which applies its own visibility rules.
import { NOT_CUT } from '../introductions/service.ts';
import { noopLogger, errFields, type Logger } from '../introductions/logger.ts';
import { asDate, asStr, fail, isUuid, ok, TRUSTED_TYPES, type Out, type SocialPool } from '../social/db.ts';

export interface InboxItem { id: string; event: string; requestId: string; createdAt: string; read: boolean }
export interface Inbox {
  items: InboxItem[];
  unread: number;
  /** Things waiting for THIS person's answer right now. */
  waiting: { introductions: number; /** Which ones, so the app can leave out those this person chose to ignore. */ introductionIds: string[]; connections: number };
}
export const INBOX_DAYS = 90;
/** Requests that need this person's answer. They cannot be hidden: hiding them would stop the introduction process. */
export interface QuietHoursValue { start: number; end: number; offset: number }
export interface NotifPrefs { progressUpdates: boolean; quietHours: QuietHoursValue | null; /** Optional emails. Security messages are always sent. */ emailUpdates: boolean }
export const ACTIONABLE = ['introduction_requested', 'introduction_consent_needed'];
const SHOWN = 20;

export class InboxService {
  private readonly pool: SocialPool;
  private readonly log: Logger;
  constructor(pool: SocialPool, opts: { logger?: Logger } = {}) { this.pool = pool; this.log = opts.logger ?? noopLogger; }

  async get(userId: string): Promise<Out<Inbox>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    // Same visibility as the introduction list: the target sees nothing until the connector has accepted. Blocked pairs are left out.
    const visible = `FROM notification_outbox n JOIN introduction_requests r ON r.id = n.request_id
      WHERE n.recipient_user_id = $1 AND n.created_at > now() - make_interval(days => ${INBOX_DAYS})
        AND (r.requester_id = $1 OR r.connector_id = $1 OR (r.target_id = $1 AND r.connector_accepted_at IS NOT NULL))
        AND (n.event_type = ANY(ARRAY['introduction_requested','introduction_consent_needed']) OR COALESCE((SELECT p.progress_updates FROM notification_prefs p WHERE p.user_id = $1), true))
        AND NOT wcim_users_blocked($1::uuid, r.requester_id) AND NOT wcim_users_blocked($1::uuid, r.connector_id) AND NOT wcim_users_blocked($1::uuid, r.target_id)`;
    try {
      const [list, unread, waiting] = await Promise.all([
        this.pool.query(`SELECT n.id::text AS id, n.event_type, n.request_id, n.created_at, n.read_at ${visible} ORDER BY n.id DESC LIMIT ${SHOWN}`, [userId]),
        this.pool.query(`SELECT count(*)::int AS n ${visible} AND n.read_at IS NULL`, [userId]),
        this.pool.query(`SELECT
            ARRAY(SELECT r.id::text FROM introduction_requests r WHERE ${NOT_CUT('$1')} AND expires_at > now()
               AND ((connector_id = $1 AND status = 'pending_connector') OR (target_id = $1 AND status = 'pending_target')) ORDER BY r.created_at LIMIT 100) AS introductions,
            (SELECT count(*)::int FROM relationships r JOIN relationship_confirmations mc ON mc.relationship_id = r.id AND mc.confirming_user_id = $1::uuid
              WHERE r.direction = 'mutual' AND r.relationship_type = ANY($2::text[]) AND r.revoked_at IS NULL AND r.verification_status <> 'confirmed'
                AND mc.confirmation_status = 'pending' AND (r.confirm_by IS NULL OR r.confirm_by > now())) AS connections`, [userId, [...TRUSTED_TYPES]]),
      ]);
      return ok({
        items: list.rows.map((x) => ({ id: asStr(x.id), event: asStr(x.event_type), requestId: asStr(x.request_id), createdAt: asDate(x.created_at)!.toISOString(), read: x.read_at !== null })),
        unread: Number(unread.rows[0]?.n ?? 0),
        waiting: { introductions: ((waiting.rows[0]?.introductions as string[] | undefined) ?? []).length, introductionIds: (waiting.rows[0]?.introductions as string[] | undefined) ?? [], connections: Number(waiting.rows[0]?.connections ?? 0) },
      });
    } catch (e) { this.log.error('inbox.get.error', errFields(e)); return fail('INTERNAL'); }
  }

  /** Mark the caller's own items read, up to and including the newest one they were shown. `processed_at` records in-app delivery. */
  async markRead(userId: string, upTo: string): Promise<Out<{ marked: number }>> {
    if (!isUuid(userId) || !/^[0-9]{1,18}$/.test(upTo)) return fail('NOT_FOUND');
    try {
      const { rows } = await this.pool.query(`UPDATE notification_outbox SET read_at = now(), processed_at = coalesce(processed_at, now())
        WHERE recipient_user_id = $1 AND request_id IS NOT NULL AND id <= $2::bigint AND read_at IS NULL RETURNING 1`, [userId, upTo]);
      return ok({ marked: rows.length });
    } catch (e) { this.log.error('inbox.read.error', errFields(e)); return fail('INTERNAL'); }
  }

  async prefs(userId: string): Promise<Out<NotifPrefs>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    try { const { rows } = await this.pool.query(`SELECT progress_updates, quiet_start, quiet_end, tz_offset, to_jsonb(p)->>'email_updates' AS email_updates FROM notification_prefs p WHERE user_id = $1`, [userId]); const r = rows[0]; return ok({ progressUpdates: r ? r.progress_updates === true : true, quietHours: r && r.quiet_start !== null ? { start: Number(r.quiet_start), end: Number(r.quiet_end), offset: Number(r.tz_offset) } : null, emailUpdates: r ? r.email_updates !== 'false' : true }); }
    catch (e) { this.log.error('inbox.prefs.error', errFields(e)); return fail('INTERNAL'); }
  }
  async setPrefs(userId: string, change: { progressUpdates?: boolean; quietHours?: QuietHoursValue | null; emailUpdates?: boolean }): Promise<Out<NotifPrefs>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    try {
      const q = change.quietHours, hasQ = change.quietHours !== undefined;
      await this.pool.query(`INSERT INTO notification_prefs (user_id, progress_updates, quiet_start, quiet_end, tz_offset) VALUES ($1, COALESCE($2::boolean, true), $4, $5, $6)
        ON CONFLICT (user_id) DO UPDATE SET progress_updates = COALESCE($2::boolean, notification_prefs.progress_updates),
          quiet_start = CASE WHEN $3::boolean THEN $4::smallint ELSE notification_prefs.quiet_start END, quiet_end = CASE WHEN $3::boolean THEN $5::smallint ELSE notification_prefs.quiet_end END, tz_offset = CASE WHEN $3::boolean THEN $6::smallint ELSE notification_prefs.tz_offset END, updated_at = now()`,
        [userId, change.progressUpdates ?? null, hasQ, hasQ && q ? q.start : null, hasQ && q ? q.end : null, hasQ && q ? q.offset : null]);
      if (change.emailUpdates !== undefined) await this.pool.query('UPDATE notification_prefs SET email_updates = $2, updated_at = now() WHERE user_id = $1', [userId, change.emailUpdates]);
      return this.prefs(userId);
    } catch (e) { this.log.error('inbox.prefs.error', errFields(e)); return fail('INTERNAL'); }
  }
}
