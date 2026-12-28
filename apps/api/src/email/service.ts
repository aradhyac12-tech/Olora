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
import { COMMUNITY_OK, EMAILED, STILL_OPEN } from '../account/events.ts';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import * as T from './templates.ts';

/** Only a hash of an address is ever kept in the suppression list. */
export const addressHash = (email: string): string => createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
export const MAX_ATTEMPTS = 5, FRESH_HOURS = 48, LEASE_MIN = 10;

const PENDING = `n.emailed_at IS NULL AND n.email_available_at <= now()`;
/** One definition of "this person may be emailed about this row". */
const ELIGIBLE = `(u.account_status = 'active' AND n.read_at IS NULL AND n.created_at > now() - interval '${FRESH_HOURS} hours' AND n.event_type = ANY($1::text[])
  AND COALESCE((SELECT to_jsonb(p)->>'email_updates' FROM notification_prefs p WHERE p.user_id = n.recipient_user_id), 'true') <> 'false'
  AND (
    (n.request_id IS NOT NULL AND r.id IS NOT NULL
      AND (r.requester_id = n.recipient_user_id OR r.connector_id = n.recipient_user_id OR (r.target_id = n.recipient_user_id AND r.connector_accepted_at IS NOT NULL))
      AND ${STILL_OPEN}
      AND (n.event_type = ANY($2::text[]) OR COALESCE((SELECT p.progress_updates FROM notification_prefs p WHERE p.user_id = n.recipient_user_id), true))
      AND NOT wcim_users_blocked(n.recipient_user_id, r.requester_id) AND NOT wcim_users_blocked(n.recipient_user_id, r.connector_id) AND NOT wcim_users_blocked(n.recipient_user_id, r.target_id))
    OR (n.request_id IS NULL AND n.event_type = 'welcome')
    OR (n.request_id IS NULL AND n.event_type = 'connection_confirmed'
      AND EXISTS (SELECT 1 FROM relationships x WHERE x.id = (n.payload->>'ref')::uuid AND x.verification_status = 'confirmed')
      AND NOT EXISTS (SELECT 1 FROM relationship_confirmations rc WHERE rc.relationship_id = (n.payload->>'ref')::uuid AND rc.confirming_user_id <> n.recipient_user_id AND wcim_users_blocked(n.recipient_user_id, rc.confirming_user_id)))
    OR (n.request_id IS NULL AND n.event_type = 'connection_requested'
      AND EXISTS (SELECT 1 FROM relationships x JOIN relationship_confirmations me ON me.relationship_id = x.id AND me.confirming_user_id = n.recipient_user_id AND me.confirmation_status = 'pending'
        WHERE x.id = (n.payload->>'ref')::uuid AND x.revoked_at IS NULL AND x.verification_status <> 'confirmed' AND NOT wcim_users_blocked(x.source_user_id, x.target_user_id)))
    OR (n.request_id IS NULL AND n.event_type IN ('check_decided','check_waiting','app_problem'))
    OR (n.event_type = 'community_approved' AND ${COMMUNITY_OK})
  ))`;
const FROM = `FROM notification_outbox n JOIN users u ON u.id = n.recipient_user_id LEFT JOIN introduction_requests r ON r.id = n.request_id`;

export interface EmailOptions { baseUrl: string; logger?: Logger; clock?: () => Date; /** This API's own https address, for the one-click unsubscribe header. */ apiUrl?: string | null; /** Signing secret of the provider's webhook (whsec_…). Absent = delivery reports are off. */ webhookSecret?: string | null }

export class EmailDispatchService {
  private readonly pool: SocialPool; private readonly mailer: Mailer; private readonly base: string; private readonly log: Logger; private readonly apiUrl: string | null; private readonly secret: Buffer | null;
  constructor(pool: SocialPool, mailer: Mailer, o: EmailOptions) { this.pool = pool; this.mailer = mailer; this.base = o.baseUrl.replace(/\/+$/, ''); this.log = o.logger ?? noopLogger;
    this.apiUrl = /^https:\/\/[a-z0-9.-]+$/i.test((o.apiUrl ?? '').replace(/\/+$/, '')) ? o.apiUrl!.replace(/\/+$/, '') : null; const k = (o.webhookSecret ?? '').trim().replace(/^whsec_/, ''); this.secret = k ? Buffer.from(k, 'base64') : null; }
  get webhookReady(): boolean { return this.secret !== null && this.secret.length >= 16; }
  get enabled(): boolean { return this.mailer.configured; }

  private compose(event: string, name: string | null, stop: string | null): T.Rendered | null {
    switch (event) {
      case 'welcome': return T.welcome(this.base, name, stop);
      case 'introduction_requested': return T.introductionRequested(this.base, name, stop);
      case 'introduction_consent_needed': return T.introductionConsentNeeded(this.base, name, stop);
      case 'introduction_accepted': return T.introductionAccepted(this.base, name, stop);
      case 'connection_requested': return T.connectionRequested(this.base, name, stop);
      case 'connection_confirmed': return T.connectionConfirmed(this.base, name, stop);
      case 'check_decided': return T.checkDecided(this.base, name, stop);
      case 'check_waiting': return T.checkWaiting(this.base, name, stop);
      case 'app_problem': return T.appProblem(this.base, name, stop);
      case 'community_approved': return T.communityApproved(this.base, name, stop);
      default: return null;
    }
  }

  /** The key in this person's unsubscribe link. null on a database without migration 0057: the email then points to Settings instead. */
  private async stopKey(userId: string): Promise<string | null> {
    try { await this.pool.query('INSERT INTO notification_prefs (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]); const r = await this.pool.query('SELECT email_key FROM notification_prefs WHERE user_id = $1', [userId]); return r.rows[0]?.email_key ? String(r.rows[0].email_key) : null; } catch { return null; }
  }
  private async suppressed(email: string): Promise<boolean> {
    try { return (await this.pool.query('SELECT 1 FROM email_suppressions WHERE address_hash = $1', [addressHash(email)])).rows.length > 0; } catch { return false; }
  }
  /** From the link in an email, signed in or not. The same answer whether or not the key exists. */
  async unsubscribe(key: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/i.test(key)) return;
    try { await this.pool.query('UPDATE notification_prefs SET email_updates = false, updated_at = now() WHERE email_key = $1::uuid', [key]); } catch (e) { this.log.error('email.unsubscribe.error', errFields(e)); }
  }
  /** A delivery report from Resend (Svix signature: HMAC-SHA256 over "id.timestamp.body", at most five minutes old). False = not genuine. */
  async report(h: { id: string; timestamp: string; signature: string }, raw: string, now = Date.now()): Promise<boolean> {
    if (!this.webhookReady || !h.id || !/^[0-9]{9,11}$/.test(h.timestamp) || Math.abs(now / 1000 - Number(h.timestamp)) > 300) return false;
    const want = createHmac('sha256', this.secret!).update(`${h.id}.${h.timestamp}.${raw}`).digest();
    if (!h.signature.split(' ').some((x) => { const got = Buffer.from(x.replace(/^v1,/, ''), 'base64'); return x.startsWith('v1,') && got.length === want.length && timingSafeEqual(got, want); })) return false;
    let e: { type?: string; data?: { email_id?: string; to?: unknown; bounce?: { type?: string } } }; try { e = JSON.parse(raw) as typeof e; } catch { return false; }
    const what = e.type === 'email.delivered' ? 'delivered' : e.type === 'email.complained' ? 'complained' : e.type === 'email.bounced' ? 'bounced' : null; if (!what) return true;
    const id = typeof e.data?.email_id === 'string' ? e.data.email_id : '';
    // A later "delivered" never hides a bounce or a complaint.
    if (id) await this.pool.query(`UPDATE notification_outbox SET email_delivery = $2 WHERE email_message_id = $1 AND (email_delivery IS NULL OR email_delivery = 'delivered')`, [id, what]);
    if (what === 'complained' || (what === 'bounced' && !/transient|undetermined/i.test(e.data?.bounce?.type ?? ''))) {
      for (const to of (Array.isArray(e.data?.to) ? e.data!.to : [e.data?.to]).filter((x): x is string => typeof x === 'string').slice(0, 5)) await this.pool.query(`INSERT INTO email_suppressions (address_hash, reason) VALUES ($1, $2) ON CONFLICT (address_hash) DO UPDATE SET reason = EXCLUDED.reason`, [addressHash(to), what]);
    }
    this.log.info('email.report', { what }); return true;
  }

  /** One pass. Returns how many emails the provider accepted. Never throws. */
  async dispatch(limit = 25): Promise<number> {
    if (!this.mailer.configured) return 0;
    let sent = 0;
    try {
      const args = [EMAILED, ACTIONABLE as unknown as string[]];
      // Rows nobody should be emailed about are closed so they are not re-checked forever.
      await this.pool.query(`UPDATE notification_outbox SET emailed_at = now(), email_outcome = 'skipped' WHERE id IN (SELECT n.id ${FROM} WHERE ${PENDING} AND NOT ${ELIGIBLE})`, args);
      const claimed = await this.pool.query(`UPDATE notification_outbox SET email_attempts = email_attempts + 1, email_available_at = now() + interval '${LEASE_MIN} minutes'
        WHERE id IN (SELECT n.id ${FROM} WHERE ${PENDING} AND ${ELIGIBLE} ORDER BY n.id LIMIT ${Math.max(1, Math.min(100, limit))} FOR UPDATE OF n SKIP LOCKED)
        RETURNING id::text AS id, event_type, recipient_user_id::text AS uid, email_attempts AS attempts`, args);
      for (const row of claimed.rows) {
        const id = String(row.id), event = String(row.event_type), attempts = Number(row.attempts);
        try {
          const u = (await this.pool.query(`SELECT email, display_name FROM users WHERE id = $1`, [String(row.uid)])).rows[0];
          if (u && await this.suppressed(String(u.email))) { await this.close(id, 'skipped', attempts, null, 'suppressed'); this.log.info('email.suppressed', { outbox: id, event }); continue; }
          const key = u ? await this.stopKey(String(row.uid)) : null;
          const msg = u ? this.compose(event, u.display_name ? String(u.display_name) : null, key ? `${this.base}/?unsubscribe=${key}` : null) : null;
          if (!u || !msg || !validRecipient(String(u.email))) { await this.close(id, 'failed', attempts, null, 'invalid_message'); this.log.warn('email.rejected', { outbox: id, event, reason: 'invalid_message' }); continue; }
          const res = await this.mailer.send({ to: String(u.email), subject: msg.subject, text: msg.text, html: msg.html, ...(key && this.apiUrl ? { headers: { 'List-Unsubscribe': `<${this.apiUrl}/v1/email/unsubscribe/${key}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}), idempotencyKey: `olora-outbox-${id}` });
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

  private async close(id: string, outcome: 'sent' | 'failed' | 'skipped', attempts: number, messageId: string | null, error: string | null): Promise<void> {
    await this.pool.query(`UPDATE notification_outbox SET emailed_at = now(), email_outcome = $2, email_attempts = $3, email_message_id = $4, email_error = $5 WHERE id = $1::bigint`, [id, outcome, attempts, messageId, error]);
  }
}
