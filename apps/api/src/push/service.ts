// Phone push: remember each person's installed apps, and turn new outbox rows into short generic notifications.
import { noopLogger, errFields, type Logger } from '../introductions/logger.ts';
import { fail, isUuid, ok, type Out, type SocialPool } from '../social/db.ts';
import { ACTIONABLE } from '../account/inbox.ts';
import type { PushSender } from './fcm.ts';
import { endpointAllowed, WEB_OFF, type WebPushSender } from './webpush.ts';

const MAX_TOKENS_PER_USER = 5, MAX_ATTEMPTS = 3;

export class PushService {
  private readonly pool: SocialPool; private readonly sender: PushSender; private readonly log: Logger; private readonly web: WebPushSender;
  constructor(pool: SocialPool, sender: PushSender, log: Logger = noopLogger, web: WebPushSender = WEB_OFF) { this.pool = pool; this.sender = sender; this.log = log; this.web = web; }
  get enabled(): boolean { return this.sender.configured || this.web.configured; }
  get webKey(): string | null { return this.web.configured ? this.web.publicKey : null; }

  async registerWeb(userId: string, sub: { endpoint: string; p256dh: string; auth: string }): Promise<Out<{ registered: true }>> {
    if (!isUuid(userId) || !this.web.configured || !endpointAllowed(sub.endpoint)) return fail('INVALID_INPUT');
    try {
      await this.pool.query(`INSERT INTO web_push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1,$2,$3,$4) ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, last_seen = now()`, [userId, sub.endpoint, sub.p256dh, sub.auth]);
      await this.pool.query(`DELETE FROM web_push_subscriptions WHERE user_id = $1 AND id NOT IN (SELECT id FROM web_push_subscriptions WHERE user_id = $1 ORDER BY last_seen DESC, id DESC LIMIT ${MAX_TOKENS_PER_USER})`, [userId]);
      return ok({ registered: true });
    } catch (e) { this.log.error('push.web.register.error', errFields(e)); return fail('INTERNAL'); }
  }
  async unregisterWeb(userId: string, endpoint: string): Promise<Out<{ removed: number }>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    try { const r = await this.pool.query(`DELETE FROM web_push_subscriptions WHERE user_id = $1 AND endpoint = $2 RETURNING 1`, [userId, endpoint]); return ok({ removed: r.rows.length }); }
    catch (e) { this.log.error('push.web.unregister.error', errFields(e)); return fail('INTERNAL'); }
  }

  async register(userId: string, token: string): Promise<Out<{ registered: true }>> {
    if (!isUuid(userId) || token.length < 20 || token.length > 4096) return fail('INVALID_INPUT');
    try {
      // The same device signing in as someone else moves the token; one person keeps the newest few.
      await this.pool.query(`INSERT INTO device_tokens (user_id, token) VALUES ($1, $2) ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, last_seen = now()`, [userId, token]);
      await this.pool.query(`DELETE FROM device_tokens WHERE user_id = $1 AND id NOT IN (SELECT id FROM device_tokens WHERE user_id = $1 ORDER BY last_seen DESC, id DESC LIMIT ${MAX_TOKENS_PER_USER})`, [userId]);
      return ok({ registered: true });
    } catch (e) { this.log.error('push.register.error', errFields(e)); return fail('INTERNAL'); }
  }
  async unregister(userId: string, token: string): Promise<Out<{ removed: number }>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    try { const r = await this.pool.query(`DELETE FROM device_tokens WHERE user_id = $1 AND token = $2 RETURNING 1`, [userId, token]); return ok({ removed: r.rows.length }); }
    catch (e) { this.log.error('push.unregister.error', errFields(e)); return fail('INTERNAL'); }
  }

  /** One pass: new outbox rows that the person may see (same rules as the in-app list) become one push each. Returns how many were sent. */
  async dispatch(limit = 50): Promise<number> {
    if (!this.enabled) return 0;
    let sent = 0;
    try {
      const { rows } = await this.pool.query(`SELECT n.id::text AS id, n.event_type, n.recipient_user_id::text AS uid, n.attempts
        FROM notification_outbox n LEFT JOIN introduction_requests r ON r.id = n.request_id
        LEFT JOIN relationships rel ON rel.id = CASE WHEN n.request_id IS NULL AND n.event_type IN ('connection_requested','connection_confirmed','connection_declined') THEN (n.payload->>'ref')::uuid END
        LEFT JOIN relationship_confirmations mine ON mine.relationship_id = rel.id AND mine.confirming_user_id = n.recipient_user_id
        LEFT JOIN notification_prefs q ON q.user_id = n.recipient_user_id
        LEFT JOIN LATERAL (SELECT ((((extract(hour FROM now() AT TIME ZONE 'UTC')::int * 60 + extract(minute FROM now() AT TIME ZONE 'UTC')::int + COALESCE(q.tz_offset, 0)) % 1440) + 1440) % 1440) AS lm) t ON true
        WHERE n.pushed_at IS NULL
          AND (q.quiet_start IS NULL OR NOT (CASE WHEN q.quiet_start <= q.quiet_end THEN t.lm >= q.quiet_start AND t.lm < q.quiet_end ELSE t.lm >= q.quiet_start OR t.lm < q.quiet_end END)) AND n.read_at IS NULL AND n.available_at <= now() AND n.created_at > now() - interval '1 day'
          AND ((n.request_id IS NOT NULL
                 AND (r.requester_id = n.recipient_user_id OR r.connector_id = n.recipient_user_id OR (r.target_id = n.recipient_user_id AND r.connector_accepted_at IS NOT NULL))
                 AND (n.event_type = ANY($1::text[]) OR COALESCE((SELECT p.progress_updates FROM notification_prefs p WHERE p.user_id = n.recipient_user_id), true))
                 AND NOT wcim_users_blocked(n.recipient_user_id, r.requester_id) AND NOT wcim_users_blocked(n.recipient_user_id, r.connector_id) AND NOT wcim_users_blocked(n.recipient_user_id, r.target_id))
            OR (n.request_id IS NULL AND rel.id IS NOT NULL
                 AND NOT wcim_users_blocked(n.recipient_user_id, CASE WHEN rel.source_user_id = n.recipient_user_id THEN rel.target_user_id ELSE rel.source_user_id END)
                 AND ((n.event_type = 'connection_requested' AND rel.revoked_at IS NULL AND rel.verification_status <> 'confirmed' AND mine.confirmation_status = 'pending')
                   OR (n.event_type = 'connection_confirmed' AND rel.revoked_at IS NULL AND rel.verification_status = 'confirmed')
                   OR (n.event_type = 'connection_declined'))))
        ORDER BY n.id LIMIT ${Math.max(1, Math.min(200, limit))}`, [ACTIONABLE]);
      for (const row of rows) {
        const id = String(row.id), uid = String(row.uid), actionable = ACTIONABLE.includes(String(row.event_type)) || row.event_type === 'connection_requested', conn = String(row.event_type).startsWith('connection_');
        const toks = (await this.pool.query(`SELECT token FROM device_tokens WHERE user_id = $1`, [uid])).rows.map((t) => String(t.token));
        const subs = this.web.configured ? (await this.pool.query(`SELECT endpoint, p256dh, auth FROM web_push_subscriptions WHERE user_id = $1`, [uid])).rows : [];
        let retry = false, delivered = 0;
        const text = row.event_type === 'connection_requested' ? 'Someone wants to connect with you.' : row.event_type === 'connection_confirmed' ? 'Your connection request was accepted.' : row.event_type === 'connection_declined' ? 'Your connection request was not accepted.' : actionable ? 'Something is waiting for your answer.' : 'You have a new update.';
        for (const s of subs) {
          const res = await this.web.send({ endpoint: String(s.endpoint), p256dh: String(s.p256dh), auth: String(s.auth) }, JSON.stringify({ title: 'Olora', body: text, kind: actionable ? 'action' : 'update', open: conn ? 'connections' : 'introductions', tag: `olora-${actionable ? 'action' : 'update'}` }));
          if (res === 'sent') { sent++; delivered++; }
          else if (res === 'dead') await this.pool.query(`DELETE FROM web_push_subscriptions WHERE endpoint = $1`, [String(s.endpoint)]);
          else retry = true;
        }
        for (const token of this.sender.configured ? toks : []) {
          const res = await this.sender.send({ token, title: 'Olora', body: text, kind: actionable ? 'action' : 'update' });
          if (res === 'sent') { sent++; delivered++; }
          else if (res === 'dead') await this.pool.query(`DELETE FROM device_tokens WHERE token = $1`, [token]);
          else retry = true;
        }
        const tries = Number(row.attempts) + 1;
        if (retry && tries < MAX_ATTEMPTS) await this.pool.query(`UPDATE notification_outbox SET attempts = $2, available_at = now() + interval '1 minute' WHERE id = $1::bigint`, [id, tries]);
        else {
          // pushed_at only means "finished with"; push_outcome says whether a phone was actually reached.
          const outcome = delivered > 0 ? 'sent' : toks.length + subs.length === 0 ? 'no_device' : 'failed';
          await this.pool.query(`UPDATE notification_outbox SET pushed_at = now(), attempts = $2, push_outcome = $3 WHERE id = $1::bigint`, [id, tries, outcome]);
        }
      }
    } catch (e) { this.log.error('push.dispatch.error', errFields(e)); }
    return sent;
  }
}
