// OLOra Tap: a short-lived, single-use, explicitly started in-person exchange.
// The QR/NFC token is only a random lookup key (192 bits, SHA-256 at rest, 2 minute life, redeemed once). It carries no profile data.
// Nothing connects automatically: both people see the other's card and BOTH confirm; only then the existing ConnectionService creates and confirms the relationship in one transaction.
import { createHash, randomBytes } from 'node:crypto';
import type { PgQueryable } from '../graph/pgStore.ts';
import { BaseService } from '../trust/common.ts';
import type { ConnectionService } from '../social/connections.ts';
import { asStr, fail, isUuid, ok, type Out, type SocialPool } from '../social/db.ts';
import type { Logger } from '../introductions/logger.ts';

export const TAP_TTL_SECONDS = 120;
export const TAP_TOKEN = /^[A-Za-z0-9_-]{32}$/;
export type TapVia = 'qr' | 'nfc';
export type TapStatus = 'waiting_for_peer' | 'exchanged' | 'confirmed' | 'completed' | 'expired' | 'cancelled' | 'rejected';
export interface TapPeer { username: string; displayName: string; avatarUrl: string | null }
export interface TapView {
  id: string; role: 'host' | 'guest'; status: TapStatus; via: TapVia; expiresAt: string;
  peer: TapPeer | null; youConfirmed: boolean; theyConfirmed: boolean; connectionId: string | null;
}
export const tapHash = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');
type Row = Record<string, unknown>;
const LIVE = `('waiting_for_peer','exchanged','confirmed')`;

export class TapService extends BaseService {
  private readonly conns: ConnectionService;
  constructor(pool: SocialPool, conns: ConnectionService, logger?: Logger) { super(pool, logger); this.conns = conns; }

  /** Host starts an exchange. Any earlier open exchange of this person is cancelled first, so at most one code is live per person. */
  async start(userId: string, via: TapVia): Promise<Out<{ session: TapView; token: string }>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    return this.tx('tap.start', async (c) => {
      const u = await c.query(`SELECT account_status FROM users WHERE id = $1 FOR SHARE`, [userId]);
      if (!u.rows[0] || asStr(u.rows[0].account_status) !== 'active') return fail('NOT_FOUND');
      await c.query(`UPDATE tap_exchanges SET status = 'cancelled', updated_at = now() WHERE host_id = $1 AND status IN ${LIVE}`, [userId]);
      const token = randomBytes(24).toString('base64url');
      const r = await c.query(
        `INSERT INTO tap_exchanges (host_id, token_hash, via, expires_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4::int)) RETURNING id`,
        [userId, tapHash(token), via, TAP_TTL_SECONDS]);
      const v = await this.view(c, userId, asStr(r.rows[0]!.id));
      return v ? ok({ session: v, token }) : fail('INTERNAL');
    });
  }

  /** The other person scans/reads the token. Single use: the row moves to `exchanged` under a row lock. Every refusal looks the same (NOT_FOUND) so tokens cannot be probed. */
  async redeem(userId: string, token: string): Promise<Out<TapView>> {
    if (!isUuid(userId) || !TAP_TOKEN.test(token)) return fail('NOT_FOUND');
    return this.tx('tap.redeem', async (c) => {
      const r = await c.query(`SELECT id, host_id, status, expires_at <= now() AS late FROM tap_exchanges WHERE token_hash = $1 FOR UPDATE`, [tapHash(token)]);
      const row = r.rows[0];
      if (!row) return fail('NOT_FOUND');
      const host = asStr(row.host_id);
      if (host === userId) return fail('INVALID_INPUT'); // your own code
      if (asStr(row.status) !== 'waiting_for_peer') return fail('NOT_FOUND'); // replayed, used, cancelled
      if (row.late === true) { await c.query(`UPDATE tap_exchanges SET status = 'expired', updated_at = now() WHERE id = $1`, [row.id]); return fail('EXPIRED'); }
      await c.query('SELECT pg_advisory_xact_lock_shared(wcim_pair_lock_key($1::uuid, $2::uuid))', [userId, host]);
      const ok2 = await c.query(
        `SELECT (SELECT account_status FROM users WHERE id = $1) = 'active' AS me, (SELECT account_status FROM users WHERE id = $2) = 'active' AS them, wcim_users_blocked($1::uuid, $2::uuid) AS blocked`, [userId, host]);
      if (ok2.rows[0]!.me !== true || ok2.rows[0]!.them !== true || ok2.rows[0]!.blocked === true) return fail('NOT_FOUND');
      await c.query(`UPDATE tap_exchanges SET guest_id = $2, status = 'exchanged', updated_at = now() WHERE id = $1`, [row.id, userId]);
      const v = await this.view(c, userId, asStr(row.id));
      return v ? ok(v) : fail('INTERNAL');
    });
  }

  async get(userId: string, id: string): Promise<Out<TapView>> {
    if (!isUuid(userId) || !isUuid(id)) return fail('NOT_FOUND');
    return this.guard('tap.get', async () => {
      await this.pool.query(`UPDATE tap_exchanges SET status = 'expired', updated_at = now() WHERE id = $1 AND status IN ${LIVE} AND expires_at <= now()`, [id]);
      const v = await this.view(this.pool, userId, id);
      return v ? ok(v) : fail('NOT_FOUND');
    });
  }

  /** Idempotent. One side confirming records only that side; the second confirmation creates the connection atomically through the existing connection service. */
  async confirm(userId: string, id: string): Promise<Out<TapView>> {
    if (!isUuid(userId) || !isUuid(id)) return fail('NOT_FOUND');
    return this.tx('tap.confirm', async (c) => {
      const row = await this.lock(c, userId, id);
      if (!row) return fail('NOT_FOUND');
      const st = asStr(row.status);
      if (st === 'completed') return this.out(c, userId, id);
      if (st === 'expired' || row.late === true) { await c.query(`UPDATE tap_exchanges SET status = 'expired', updated_at = now() WHERE id = $1 AND status IN ${LIVE}`, [id]); return fail('EXPIRED'); }
      if (st !== 'exchanged' && st !== 'confirmed') return fail('INVALID_STATE');
      const host = asStr(row.host_id), guest = asStr(row.guest_id);
      const col = userId === host ? 'host_confirmed_at' : 'guest_confirmed_at';
      await c.query(`UPDATE tap_exchanges SET ${col} = COALESCE(${col}, now()), status = 'confirmed', updated_at = now() WHERE id = $1`, [id]);
      const both = await c.query(`SELECT host_confirmed_at IS NOT NULL AND guest_confirmed_at IS NOT NULL AS both FROM tap_exchanges WHERE id = $1`, [id]);
      if (both.rows[0]!.both === true) {
        await c.query('SAVEPOINT tap_connect');
        const made = await this.conns.createPendingOn(c, host, guest, 'acquaintance', null);
        if (made.ok) {
          const done = await this.conns.confirmOn(c, guest, made.value.id);
          if (!done.ok) { await c.query('ROLLBACK TO SAVEPOINT tap_connect'); return fail(done.code); }
          await c.query(`UPDATE tap_exchanges SET status = 'completed', relationship_id = $2, updated_at = now() WHERE id = $1`, [id, made.value.id]);
        } else if (made.code === 'ALREADY_CONNECTED') {
          await c.query('ROLLBACK TO SAVEPOINT tap_connect');
          await c.query(`UPDATE tap_exchanges SET status = 'completed', updated_at = now() WHERE id = $1`, [id]);
        } else { await c.query('ROLLBACK TO SAVEPOINT tap_connect'); return fail(made.code); }
      }
      return this.out(c, userId, id);
    });
  }

  /** Either participant says no (after an exchange). Rejecting ends the exchange for both; no relationship is created. */
  async reject(userId: string, id: string): Promise<Out<TapView>> {
    return this.end(userId, id, 'rejected', true);
  }
  /** The host cancels their own code, or either person leaves before both confirmed. */
  async cancel(userId: string, id: string): Promise<Out<TapView>> {
    return this.end(userId, id, 'cancelled', false);
  }

  private end(userId: string, id: string, to: 'rejected' | 'cancelled', needPeer: boolean): Promise<Out<TapView>> {
    if (!isUuid(userId) || !isUuid(id)) return Promise.resolve(fail('NOT_FOUND'));
    return this.tx(`tap.${to}`, async (c) => {
      const row = await this.lock(c, userId, id);
      if (!row) return fail('NOT_FOUND');
      const st = asStr(row.status);
      if (st === to) return this.out(c, userId, id); // idempotent
      if (needPeer && row.guest_id === null) return fail('INVALID_STATE');
      if (st === 'completed' || st === 'expired' || st === 'cancelled' || st === 'rejected') return fail('INVALID_STATE');
      await c.query(`UPDATE tap_exchanges SET status = $2, updated_at = now() WHERE id = $1`, [id, to]);
      return this.out(c, userId, id);
    });
  }

  private async lock(c: PgQueryable, userId: string, id: string): Promise<Row | null> {
    const r = await c.query(`SELECT *, expires_at <= now() AS late FROM tap_exchanges WHERE id = $1 AND (host_id = $2 OR guest_id = $2) FOR UPDATE`, [id, userId]);
    return (r.rows[0] as Row | undefined) ?? null;
  }
  private async out(c: PgQueryable, userId: string, id: string): Promise<Out<TapView>> { const v = await this.view(c, userId, id); return v ? ok(v) : fail('NOT_FOUND'); }

  /** Participant-only view. The peer is shown by the same public fields the profile card uses (name, picture, username); the card itself is fetched through the existing authorised card API. */
  private async view(c: PgQueryable, userId: string, id: string): Promise<TapView | null> {
    const r = await c.query(
      `SELECT t.*, o.username AS o_username, o.display_name AS o_name, o.avatar_url AS o_avatar
         FROM tap_exchanges t LEFT JOIN users o ON o.id = CASE WHEN t.host_id = $2 THEN t.guest_id ELSE t.host_id END
        WHERE t.id = $1 AND (t.host_id = $2 OR t.guest_id = $2)`, [id, userId]);
    const t = r.rows[0] as Row | undefined;
    if (!t) return null;
    const host = asStr(t.host_id) === userId;
    const showPeer = !host || t.guest_id !== null;
    const peer = showPeer && t.o_username ? { username: asStr(t.o_username), displayName: asStr(t.o_name), avatarUrl: t.o_avatar ? asStr(t.o_avatar) : null } : null;
    const mine = host ? t.host_confirmed_at : t.guest_confirmed_at, theirs = host ? t.guest_confirmed_at : t.host_confirmed_at;
    const exp = t.expires_at instanceof Date ? t.expires_at : new Date(asStr(t.expires_at));
    return { id: asStr(t.id), role: host ? 'host' : 'guest', status: asStr(t.status) as TapStatus, via: asStr(t.via) as TapVia, expiresAt: exp.toISOString(), peer,
      youConfirmed: mine !== null, theyConfirmed: theirs !== null, connectionId: t.relationship_id ? asStr(t.relationship_id) : null };
  }
}
