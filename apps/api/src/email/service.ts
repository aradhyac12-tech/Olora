// Email for events that already exist in the notification outbox. The same row feeds the in-app list, the phone push and now an email, each tracked separately.
// Rules kept here:
// - Only real business events are mailed (see EMAIL_EVENTS). Opening or refreshing a screen never creates a row.
// - A row is claimed with a lease (SKIP LOCKED), so two API instances cannot mail the same event; the provider also receives an idempotency key.
// - Transient failures retry with exponential backoff (1, 2, 4, 8 minutes) up to MAX_ATTEMPTS; permanent ones stop at once. Neither blocks any request: this runs on a timer.
// - A person who may not see the event in the app (blocked, not a participant yet, account not active) never gets an email about it.
// - Logs carry the outbox id, event and outcome only: no address, name, code or message body.
import { errFields, noopLogger, type Logger } from '../introductions/logger.ts';
import type { SocialPool } from '../social/db.ts';
import { ACTIONABLE } from '../account/inbox.ts';
import { MailError, validRecipient, type Mailer } from '../trust/mailer.ts';
import * as T from './templates.ts';

export const EMAIL_EVENTS = ['welcome', 'introduction_requested', 'introduction_consent_needed', 'introduction_accepted', 'connection_confirmed'] as const;
export const MAX_ATTEMPTS = 5, FRESH_HOURS = 48, LEASE_MIN = 10;

const PENDING = `n.emailed_at IS NULL AND n.email_available_at <= now()`;
/** One definition of "this person may be emailed about this row". */
const ELIGIBLE = `(u.account_status = 'active' AND n.read_at IS NULL AND n.created_at > now() - interval '${FRESH_HOURS} hours' AND n.event_type = ANY($1::text[])
  AND (
    (n.request_id IS NOT NULL AND r.id IS NOT NULL
      AND (r.requester_id = n.recipient_user_id OR r.connector_id = n.recipient_user_id OR (r.target_id = n.recipient_user_id AND r.connector_accepted_at IS NOT NULL))
      AND (n.event_type = ANY($2::text[]) OR COALESCE((SELECT p.progress_updates FROM notification_prefs p WHERE p.user_id = n.recipient_user_id), true))
      AND NOT wcim_users_blocked(n.recipient_user_id, r.requester_id) AND NOT wcim_users_blocked(n.recipient_user_id, r.connector_id) AND NOT wcim_users_blocked(n.recipient_user_id, r.target_id))
    OR (n.request_id IS NULL AND n.event_type = 'welcome')
    OR (n.request_id IS NULL AND n.event_type = 'connection_confirmed'
      AND EXISTS (SELECT 1 FROM relationships x WHERE x.id = (n.payload->>'ref')::uuid AND x.verification_status = 'confirmed')
      AND NOT EXISTS (SELECT 1 FROM relationship_confirmations rc WHERE rc.relationship_id = (n.payload->>'ref')::uuid AND rc.confirming_user_id <> n.recipient_user_id AND wcim_users_blocked(n.recipient_user_id, rc.confirming_user_id)))
  ))`;
const FROM = `FROM notification_outbox n JOIN users u ON u.id = n.recipient_user_id LEFT JOIN introduction_requests r ON r.id = n.request_id`;

export interface EmailOptions { baseUrl: string; logger?: Logger; clock?: () => Date }

export class EmailDispatchService {
  private readonly pool: SocialPool; private readonly mailer: Mailer; private readonly base: string; private readonly log: Logger;
  constructor(pool: SocialPool, mailer: Mailer, o: EmailOptions) { this.pool = pool; this.mailer = mailer; this.base = o.baseUrl.replace(/\/+$/, ''); this.log = o.logger ?? noopLogger; }
  get enabled(): boolean { return this.mailer.configured; }

  private compose(event: string, name: string | null): T.Rendered | null {
    switch (event) {
      case 'welcome': return T.welcome(this.base, name);
      case 'introduction_requested': return T.introductionRequested(this.base, name);
      case 'introduction_consent_needed': return T.introductionConsentNeeded(this.base, name);
      case 'introduction_accepted': return T.introductionAccepted(this.base, name);
      case 'connection_confirmed': return T.connectionConfirmed(this.base, name);
      default: return null;
    }
  }

  /** One pass. Returns how many emails the provider accepted. Never throws. */
  async dispatch(limit = 25): Promise<number> {
    if (!this.mailer.configured) return 0;
    let sent = 0;
    try {
      const args = [EMAIL_EVENTS as unknown as string[], ACTIONABLE as unknown as string[]];
      // Rows nobody should be emailed about are closed so they are not re-checked forever.
      await this.pool.query(`UPDATE notification_outbox SET emailed_at = now(), email_outcome = 'skipped' WHERE id IN (SELECT n.id ${FROM} WHERE ${PENDING} AND NOT ${ELIGIBLE})`, args);
      const claimed = await this.pool.query(`UPDATE notification_outbox SET email_attempts = email_attempts + 1, email_available_at = now() + interval '${LEASE_MIN} minutes'
        WHERE id IN (SELECT n.id ${FROM} WHERE ${PENDING} AND ${ELIGIBLE} ORDER BY n.id LIMIT ${Math.max(1, Math.min(100, limit))} FOR UPDATE OF n SKIP LOCKED)
        RETURNING id::text AS id, event_type, recipient_user_id::text AS uid, email_attempts AS attempts`, args);
      for (const row of claimed.rows) {
        const id = String(row.id), event = String(row.event_type), attempts = Number(row.attempts);
        try {
          const u = (await this.pool.query(`SELECT email, display_name FROM users WHERE id = $1`, [String(row.uid)])).rows[0];
          const msg = u ? this.compose(event, u.display_name ? String(u.display_name) : null) : null;
          if (!u || !msg || !validRecipient(String(u.email))) { await this.close(id, 'failed', attempts, null, 'invalid_message'); this.log.warn('email.rejected', { outbox: id, event, reason: 'invalid_message' }); continue; }
          const res = await this.mailer.send({ to: String(u.email), subject: msg.subject, text: msg.text, html: msg.html, idempotencyKey: `olora-outbox-${id}` });
          await this.close(id, 'sent', attempts, res && 'id' in res ? res.id : null, null); sent++;
          this.log.info('email.sent', { outbox: id, event, attempts });
        } catch (e) {
          const permanent = e instanceof MailError ? e.permanent : false, code = e instanceof Error ? e.message.slice(0, 60) : 'error';
          if (permanent || attempts >= MAX_ATTEMPTS) { await this.close(id, 'failed', attempts, null, code); this.log.error('email.failed', { outbox: id, event, attempts, permanent, code }); }
          else { await this.pool.query(`UPDATE notification_outbox SET email_available_at = now() + (power(2, $2::int - 1) * interval '1 minute'), email_error = $3 WHERE id = $1::bigint`, [id, attempts, code]); this.log.warn('email.retry', { outbox: id, event, attempts, code }); }
        }
      }
    } catch (e) { this.log.error('email.dispatch.error', errFields(e)); }
    return sent;
  }

  private async close(id: string, outcome: 'sent' | 'failed', attempts: number, messageId: string | null, error: string | null): Promise<void> {
    await this.pool.query(`UPDATE notification_outbox SET emailed_at = now(), email_outcome = $2, email_attempts = $3, email_message_id = $4, email_error = $5 WHERE id = $1::bigint`, [id, outcome, attempts, messageId, error]);
  }
}
