// Phone push: remember each person's installed apps, and turn new outbox rows into short generic notifications.
import { noopLogger, errFields, type Logger } from '../introductions/logger.ts';
import { fail, isUuid, ok, type Out, type SocialPool } from '../social/db.ts';
import { ACTIONABLE } from '../account/inbox.ts';
import { COMMUNITY_OK, eventInfo, NEVER_PUSHED, STILL_OPEN } from '../account/events.ts';
import type { PushSender } from './fcm.ts';
import { endpointAllowed, WEB_OFF, type WebPushSender } from './webpush.ts';

const MAX_TOKENS_PER_USER = 5, MAX_ATTEMPTS = 4, LEASE_MIN = 5; // retries after 1, 4 and 16 minutes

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

  /** What this server can send, and how many of the person's devices are signed up. Counts only: never a token or an address. */
  async status(userId: string): Promise<Out<{ phone: boolean; browser: boolean; devices: number }>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    try {
      const r = await this.pool.query(`SELECT (SELECT count(*)::int FROM device_tokens WHERE user_id = $1) + (SELECT count(*)::int FROM web_push_subscriptions WHERE user_id = $1) AS n`, [userId]);
      return ok({ phone: this.sender.configured, browser: this.web.configured, devices: Number(r.rows[0]?.n ?? 0) });
    } catch (e) { this.log.error('push.status.error', errFields(e)); return fail('INTERNAL'); }
  }

  /** Sends one fixed test notice to the person's own devices now, outside the outbox, and reports what the push services said. Dead addresses are forgotten as usual. */
  async test(userId: string): Promise<Out<{ phone: boolean; browser: boolean; devices: number; sent: number }>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    try {
      const toks = (await this.pool.query(`SELECT token FROM device_tokens WHERE user_id = $1`, [userId])).rows.map((t) => String(t.token));
      const subs = (await this.pool.query(`SELECT endpoint, p256dh, auth FROM web_push_subscriptions WHERE user_id = $1`, [userId])).rows;
      const body = 'This is a test notice from Olora. Notices work on this device.', tag = 'olora-test';
      let sent = 0; const outcomes: string[] = [];
      if (this.web.configured) for (const s of subs) {
        const res = await this.web.send({ endpoint: String(s.endpoint), p256dh: String(s.p256dh), auth: String(s.auth) }, JSON.stringify({ title: 'Olora', body, kind: 'update', open: '', tag }));
        outcomes.push('web:' + res); if (res === 'sent') sent++; else if (res === 'dead') await this.pool.query(`DELETE FROM web_push_subscriptions WHERE endpoint = $1`, [String(s.endpoint)]);
      }
      if (this.sender.configured) for (const token of toks) {
        const res = await this.sender.send({ token, title: 'Olora', body, kind: 'update', open: 'introductions', tag });
        outcomes.push('phone:' + res); if (res === 'sent') sent++; else if (res === 'dead') await this.pool.query(`DELETE FROM device_tokens WHERE token = $1`, [token]);
      }
      this.log.info('push.test', { phone: this.sender.configured, browser: this.web.configured, devices: toks.length + subs.length, sent, outcomes: outcomes.join(',') }); // counts and results only
      return ok({ phone: this.sender.configured, browser: this.web.configured, devices: toks.length + subs.length, sent });
    } catch (e) { this.log.error('push.test.error', errFields(e)); return fail('INTERNAL'); }
  }

  /** One pass: new outbox rows that the person may see (same rules as the in-app list) become one push each. Returns how many were sent.
   *  Rows are claimed with a lease (SKIP LOCKED), so two passes or two servers never push the same event. A phone that already got it is not sent it again because another device failed. */
  async dispatch(limit = 50): Promise<number> {
    if (!this.enabled) return 0;
    let sent = 0;
    try {
      const { rows } = await this.pool.query(`UPDATE notification_outbox SET attempts = attempts + 1, available_at = now() + interval '${LEASE_MIN} minutes' WHERE id IN (
        SELECT n.id FROM notification_outbox n LEFT JOIN introduction_requests r ON r.id = n.request_id
        LEFT JOIN relationships rel ON rel.id = CASE WHEN n.request_id IS NULL AND n.event_type IN ('connection_requested','connection_confirmed','connection_declined') THEN (n.payload->>'ref')::uuid END
        LEFT JOIN relationship_confirmations mine ON mine.relationship_id = rel.id AND mine.confirming_user_id = n.recipient_user_id
        LEFT JOIN notification_prefs q ON q.user_id = n.recipient_user_id
        LEFT JOIN LATERAL (SELECT ((((extract(hour FROM now() AT TIME ZONE 'UTC')::int * 60 + extract(minute FROM now() AT TIME ZONE 'UTC')::int + COALESCE(q.tz_offset, 0)) % 1440) + 1440) % 1440) AS lm) t ON true
        WHERE n.pushed_at IS NULL AND n.event_type <> ALL($2::text[])
          AND (q.quiet_start IS NULL OR NOT (CASE WHEN q.quiet_start <= q.quiet_end THEN t.lm >= q.quiet_start AND t.lm < q.quiet_end ELSE t.lm >= q.quiet_start OR t.lm < q.quiet_end END)) AND n.read_at IS NULL AND n.available_at <= now() AND n.created_at > now() - interval '1 day'
          AND ((n.request_id IS NOT NULL
                 AND (r.requester_id = n.recipient_user_id OR r.connector_id = n.recipient_user_id OR (r.target_id = n.recipient_user_id AND r.connector_accepted_at IS NOT NULL))
                 AND ${STILL_OPEN}
                 AND (n.event_type = ANY($1::text[]) OR COALESCE(q.progress_updates, true))
                 AND NOT wcim_users_blocked(n.recipient_user_id, r.requester_id) AND NOT wcim_users_blocked(n.recipient_user_id, r.connector_id) AND NOT wcim_users_blocked(n.recipient_user_id, r.target_id))
            OR (n.request_id IS NULL AND rel.id IS NOT NULL
                 AND NOT wcim_users_blocked(n.recipient_user_id, CASE WHEN rel.source_user_id = n.recipient_user_id THEN rel.target_user_id ELSE rel.source_user_id END)
                 AND ((n.event_type = 'connection_requested' AND rel.revoked_at IS NULL AND rel.verification_status <> 'confirmed' AND mine.confirmation_status = 'pending')
                   OR (n.event_type = 'connection_confirmed' AND rel.revoked_at IS NULL AND rel.verification_status = 'confirmed')
                   OR (n.event_type = 'connection_declined')))
            OR (n.request_id IS NULL AND n.event_type IN ('check_decided','check_waiting','app_problem'))
            OR (n.event_type LIKE 'community\\_%' AND ${COMMUNITY_OK}))
        ORDER BY n.id LIMIT ${Math.max(1, Math.min(200, limit))} FOR UPDATE OF n SKIP LOCKED)
        RETURNING id::text AS id, event_type, recipient_user_id::text AS uid, attempts`, [ACTIONABLE, NEVER_PUSHED]);
      for (const row of rows) {
        const id = String(row.id), uid = String(row.uid), tries = Number(row.attempts), info = eventInfo(String(row.event_type)), kind = info.action ? 'action' : 'update', text = info.push ?? 'You have a new update.';
        const toks = this.sender.configured ? (await this.pool.query(`SELECT token FROM device_tokens WHERE user_id = $1`, [uid])).rows.map((t) => String(t.token)) : [];
        const subs = this.web.configured ? (await this.pool.query(`SELECT endpoint, p256dh, auth FROM web_push_subscriptions WHERE user_id = $1`, [uid])).rows : [];
        let retry = false, delivered = 0; const tag = `olora-${info.open}-${kind}`; // a newer notice of the same sort replaces the older one instead of piling up
        for (const s of subs) {
          const res = await this.web.send({ endpoint: String(s.endpoint), p256dh: String(s.p256dh), auth: String(s.auth) }, JSON.stringify({ title: 'Olora', body: text, kind, open: info.open, tag }));
          if (res === 'sent') { sent++; delivered++; }
          else if (res === 'dead') await this.pool.query(`DELETE FROM web_push_subscriptions WHERE endpoint = $1`, [String(s.endpoint)]);
          else retry = true;
        }
        for (const token of toks) {
          const res = await this.sender.send({ token, title: 'Olora', body: text, kind, open: info.open, tag });
          if (res === 'sent') { sent++; delivered++; }
          else if (res === 'dead') await this.pool.query(`DELETE FROM device_tokens WHERE token = $1`, [token]);
          else retry = true;
        }
        if (retry && delivered === 0 && tries < MAX_ATTEMPTS) await this.pool.query(`UPDATE notification_outbox SET available_at = now() + (power(4, $2::int - 1) * interval '1 minute') WHERE id = $1::bigint`, [id, tries]);
        else {
          // pushed_at only means "finished with"; push_outcome says whether a push service accepted it for at least one device. It does not prove that a phone showed it.
          const outcome = delivered > 0 ? 'sent' : toks.length + subs.length === 0 ? 'no_device' : 'failed';
          await this.pool.query(`UPDATE notification_outbox SET pushed_at = now(), push_outcome = $2 WHERE id = $1::bigint`, [id, outcome]);
        }
      }
    } catch (e) { this.log.error('push.dispatch.error', errFields(e)); }
    return sent;
  }
}
