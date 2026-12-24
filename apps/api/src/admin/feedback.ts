// Stars for the app and bug reports. Members write; administrators read inside Olora. Nothing is mailed, nothing is public.
import { asStr, fail, ok, sqlState, type Out } from '../social/db.ts';
import { BaseService, hasRole, iso, optStr, validIds } from '../trust/common.ts';
export interface MyFeedback { stars: number | null; text: string | null }
export interface FeedbackItem { id: string; kind: 'rating' | 'bug'; stars: number | null; text: string | null; place: string | null; device: string | null; displayName: string; username: string | null; at: string }
export interface FeedbackAdmin { average: number | null; count: number; stars: number[]; bugs: FeedbackItem[]; ratings: FeedbackItem[] }
const clean = (s: string | undefined | null): string | null => { const t = (s ?? '').normalize('NFC').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '').trim(); return t === '' ? null : t; };
const missing = (e: unknown): boolean => sqlState(e) === '42P01'; // database without migration 0060: the feature is not there

export class FeedbackService extends BaseService {
  async mine(userId: string): Promise<Out<MyFeedback | null>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('feedback.mine', async () => { try { const r = (await this.pool.query(`SELECT stars, body FROM app_feedback WHERE user_id = $1 AND kind = 'rating'`, [userId])).rows[0]; return ok({ stars: r ? Number(r.stars) : null, text: optStr(r?.body) }); } catch (e) { if (missing(e)) return ok(null); throw e; } });
  }
  /** One opinion per person. Text is kept when only the stars change. */
  async rate(userId: string, x: { stars: number; text?: string; device?: string }): Promise<Out<{ stars: number }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('feedback.rate', async () => {
      await this.pool.query(`INSERT INTO app_feedback (user_id, kind, stars, body, device) VALUES ($1,'rating',$2,$3,$4) ON CONFLICT (user_id) WHERE kind = 'rating' DO UPDATE SET stars = EXCLUDED.stars, body = CASE WHEN $5 THEN EXCLUDED.body ELSE app_feedback.body END, device = EXCLUDED.device, status = 'open', done_by = NULL, done_at = NULL, updated_at = now()`, [userId, x.stars, clean(x.text), clean(x.device), x.text !== undefined]);
      return ok({ stars: x.stars });
    });
  }
  async bug(userId: string, x: { text: string; place?: string; device?: string }): Promise<Out<{ sent: true }>> {
    if (!validIds(userId)) return fail('NOT_FOUND'); const text = clean(x.text); if (!text) return fail('INVALID_INPUT');
    return this.guard('feedback.bug', async () => { // the same text sent twice by a double tap or a retry is one report
      await this.pool.query(`INSERT INTO app_feedback (user_id, kind, body, place, device) SELECT $1,'bug',$2,$3,$4 WHERE NOT EXISTS (SELECT 1 FROM app_feedback WHERE user_id = $1 AND kind = 'bug' AND body = $2 AND created_at > now() - interval '10 minutes')`, [userId, text, clean(x.place), clean(x.device)]); return ok({ sent: true as const });
    });
  }
  async list(actorId: string): Promise<Out<FeedbackAdmin | null>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('feedback.list', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      try {
        const s = await this.pool.query(`SELECT stars, count(*)::int AS n FROM app_feedback WHERE kind = 'rating' GROUP BY stars`), stars = [0, 0, 0, 0, 0]; for (const r of s.rows) stars[Number(r.stars) - 1] = Number(r.n); const count = stars.reduce((a, b) => a + b, 0);
        const get = async (kind: string): Promise<FeedbackItem[]> => (await this.pool.query(`SELECT f.*, u.display_name, u.username FROM app_feedback f JOIN users u ON u.id = f.user_id WHERE f.kind = $1 AND f.status = 'open' AND f.body IS NOT NULL ORDER BY f.updated_at DESC LIMIT 100`, [kind])).rows.map((r) => ({ id: asStr(r.id), kind: asStr(r.kind) as 'rating' | 'bug', stars: r.stars === null ? null : Number(r.stars), text: optStr(r.body), place: optStr(r.place), device: optStr(r.device), displayName: asStr(r.display_name), username: optStr(r.username), at: iso(r.updated_at)! }));
        return ok({ average: count ? Math.round((stars.reduce((a, n, i) => a + n * (i + 1), 0) / count) * 10) / 10 : null, count, stars, bugs: await get('bug'), ratings: await get('rating') });
      } catch (e) { if (missing(e)) return ok(null); throw e; }
    });
  }
  async done(actorId: string, id: string): Promise<Out<{ done: true }>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.guard('feedback.done', async () => { if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND'); const r = await this.pool.query(`UPDATE app_feedback SET status = 'done', done_by = $2, done_at = now() WHERE id = $1 AND status = 'open' RETURNING 1`, [id, actorId]); return r.rows[0] ? ok({ done: true as const }) : fail('NOT_FOUND'); });
  }
}
