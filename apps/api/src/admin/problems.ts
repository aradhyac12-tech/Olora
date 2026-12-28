// Crashes and failures that the app reports by itself. Anyone may send one, also before signing in, because an app that cannot start is the worst case.
//  - The sender is never believed: every text is cleaned here again, cut to a length, and shown to administrators as plain text only.
//  - Reports of the same problem become one entry. Administrators are told once when it is new, or when it comes back in a newer version after it was marked fixed.
//  - Nothing here can hold a message, a name, an email address, a number or a sign-in value (docs/APP_PROBLEMS.md).
import { createHash } from 'node:crypto';
import { asStr, fail, ok, sqlState, withTx, type Out, type SocialPool } from '../social/db.ts';
import type { Logger } from '../introductions/logger.ts';
import { BaseService, hasRole, iso, optStr, validIds } from '../trust/common.ts';
import { notify } from '../account/events.ts';
import type { ProblemReport } from '../contracts/trust.ts';

export type ProblemKind = ProblemReport['kind'];
export interface ProblemView { id: string; kind: ProblemKind; title: string; total: number; people: number; firstAt: string; lastAt: string; build: string | null; reports: Array<{ at: string; signedIn: boolean; details: Record<string, unknown> }> }
export interface ServerState { name: string; ok: boolean; say: string }
export interface ProblemsAdmin { ready: boolean; open: ProblemView[]; fixed: number; server: ServerState[] }
/** The parts of the service that can be on or off, without their settings. */
export interface Parts { mail: boolean; phonePush: boolean; browserPush: boolean; documents: boolean; files: boolean }

/** Kept per problem: enough to compare phones, few enough to stay small. */
const KEEP = 30, TELL_PER_HOUR = 6;
/** Problems that wait until a few phones have them before anyone is told. */
const PATIENT: ReadonlySet<string> = new Set(['server', 'freeze', 'check']);

/** Takes out everything that could belong to a person, and keeps what a programmer needs. The app does the same before it sends (web/health.js). */
export function clean(s: string, max: number): string {
  return s.normalize('NFC').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '')
    .replace(/[^\s@"'<>()]{1,200}@[^\s@"'<>()]{1,200}/g, '[email]')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/([?#])[^\s)]*?(?=:\d+:\d+|[\s)]|$)/g, '')                                   // what follows a page address
    .replace(/(\b(?:reading|setting|property|properties|attribute|method|variable|key) )?(["'`])((?:(?!\2)[^\n]){1,300})\2/g, (all: string, code: string | undefined, mark: string, inner: string) => (code && /^[\w$.-]{1,40}$/.test(inner) ? all : `${code ?? ''}${mark}…${mark}`)).replace(/“[^”\n]{1,300}”/g, '“…”')            // quoted text, unless it is a name from the code
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, '[code]')
    .replace(/\+?\d(?:[\s().-]?\d){6,}/g, '[number]')
    .trim().slice(0, max);
}
/** The first of our own files named in the stack, with the function. Without line numbers: those move with every version. */
function where(stack: string): string {
  for (const l of stack.split('\n')) { const m = /(?:at\s+(?:async\s+)?([\w$.<>]+)\s+\()?(?:[a-z]+:\/\/[^\s/]*)?\/?([\w-]+\.js)\b/.exec(l) ?? /at (com\.heyolora[\w.$]*)\(()/.exec(l); if (m) return `${m[2] ?? ''}:${m[1] ?? ''}`; } return '';
}
export function fingerprint(r: Pick<ProblemReport, 'kind' | 'name' | 'message' | 'stack'>): string {
  return createHash('sha256').update([r.kind, r.name, r.message.replace(/\d+/g, '#').slice(0, 160), where(r.stack ?? '')].join('\n')).digest('hex');
}
const missing = (e: unknown): boolean => sqlState(e) === '42P01'; // a database without migration 0066

export class ProblemService extends BaseService {
  private readonly parts: Parts; private readonly started = Date.now();
  constructor(pool: SocialPool, parts: Parts, logger?: Logger) { super(pool, logger); this.parts = parts; }

  /** `userId` null: nobody was signed in. When the database cannot keep reports, the app is told so and keeps them for later. */
  async report(userId: string | null, reports: ProblemReport[]): Promise<Out<{ kept: number }>> {
    const who = userId && validIds(userId) ? userId : null; let kept = 0;
    for (const raw of reports) {
      const r = { ...raw, name: clean(raw.name, 80) || 'Problem', message: clean(raw.message, 300), stack: clean(raw.stack ?? '', 4000), place: clean(raw.place ?? '', 40), trail: (raw.trail ?? []).map((x) => clean(x, 80)), phone: Object.fromEntries(Object.entries(raw.phone ?? {}).map(([k, v]) => [clean(k, 24), typeof v === 'string' ? clean(v, 120) : v])) };
      const out = await this.guard('problems.report', () => this.keep(who, r)); if (!out.ok) return out; kept++;
    }
    return ok({ kept });
  }
  private async keep(who: string | null, r: ProblemReport): Promise<Out<true>> {
    const print = fingerprint(r), title = [r.name, r.message].filter(Boolean).join(': ').slice(0, 300), build = typeof r.phone?.web === 'string' ? r.phone.web.slice(0, 80) : null, times = r.times ?? 1;
    try {
      return await withTx<Out<true>>(this.pool, async (c) => {
        // A flood of invented problems must not fill the database: past this many new ones in a day, only known problems are counted.
        const known = (await c.query(`SELECT id, status, build, told_at, total FROM app_problems WHERE fingerprint = $1 FOR UPDATE`, [print])).rows[0];
        if (!known && Number((await c.query(`SELECT count(*)::int AS n FROM app_problems WHERE first_at > now() - interval '1 day'`)).rows[0]!.n) >= 200) return ok(true as const);
        const back = known?.status === 'fixed' && build !== null && build !== optStr(known.build), p = known
          ? (await c.query(`UPDATE app_problems SET total = total + $2, last_at = now(), build = CASE WHEN status = 'open' OR $4 THEN COALESCE($3, build) ELSE build END, status = CASE WHEN $4 THEN 'open' ELSE status END, told_at = CASE WHEN $4 THEN NULL ELSE told_at END, fixed_at = CASE WHEN $4 THEN NULL ELSE fixed_at END WHERE id = $1 RETURNING id, status, total, told_at`, [known.id, times, build, back])).rows[0]!
          : (await c.query(`INSERT INTO app_problems (fingerprint, kind, title, total, build) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (fingerprint) DO UPDATE SET total = app_problems.total + EXCLUDED.total, last_at = now() RETURNING id, status, total, told_at`, [print, r.kind, title, times, build])).rows[0]!;
        await c.query(`INSERT INTO app_problem_reports (problem_id, user_id, details) VALUES ($1,$2,$3::jsonb)`, [p.id, who, JSON.stringify({ message: r.message, stack: r.stack, place: r.place, trail: r.trail, phone: r.phone, happenedAt: r.at, times })]);
        await c.query(`DELETE FROM app_problem_reports WHERE problem_id = $1 AND id NOT IN (SELECT id FROM app_problem_reports WHERE problem_id = $1 ORDER BY created_at DESC LIMIT ${KEEP})`, [p.id]);
        if (p.status === 'open' && p.told_at === null && (!PATIENT.has(r.kind) || Number(p.total) >= 3)
          && Number((await c.query(`SELECT count(*)::int AS n FROM app_problems WHERE told_at > now() - interval '1 hour'`)).rows[0]!.n) < TELL_PER_HOUR) {
          await c.query(`UPDATE app_problems SET told_at = now() WHERE id = $1`, [p.id]);
          for (const a of (await c.query(`SELECT user_id FROM staff_roles WHERE role = 'admin' LIMIT 20`)).rows) await notify(c, 'app_problem', asStr(a.user_id), asStr(p.id));
        }
        this.log.warn('app.problem', { kind: r.kind, problem: asStr(p.id), build }); return ok(true as const);
      });
    } catch (e) { if (missing(e)) { this.log.warn('app.problem_not_kept', { kind: r.kind, missing: '0066_app_problems' }); return fail('DELIVERY_UNAVAILABLE'); } throw e; }
  }

  async list(actorId: string): Promise<Out<ProblemsAdmin>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('problems.list', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND'); let ready = true, open: ProblemView[] = [], fixed = 0;
      try {
        const rows = (await this.pool.query(`SELECT p.*, (SELECT count(DISTINCT x.user_id)::int FROM app_problem_reports x WHERE x.problem_id = p.id) AS people,
            (SELECT COALESCE(jsonb_agg(jsonb_build_object('at', y.created_at, 'signedIn', y.user_id IS NOT NULL, 'details', y.details) ORDER BY y.created_at DESC), '[]'::jsonb) FROM (SELECT * FROM app_problem_reports z WHERE z.problem_id = p.id ORDER BY z.created_at DESC LIMIT 3) y) AS reports
          FROM app_problems p WHERE p.status = 'open' ORDER BY (p.kind IN ('crash','blank','load')) DESC, p.last_at DESC LIMIT 60`)).rows;
        open = rows.map((r) => ({ id: asStr(r.id), kind: asStr(r.kind) as ProblemKind, title: asStr(r.title), total: Number(r.total), people: Number(r.people), firstAt: iso(r.first_at)!, lastAt: iso(r.last_at)!, build: optStr(r.build), reports: (r.reports as ProblemView['reports']).map((x) => ({ at: iso(x.at)!, signedIn: x.signedIn, details: x.details })) }));
        fixed = Number((await this.pool.query(`SELECT count(*)::int AS n FROM app_problems WHERE status = 'fixed'`)).rows[0]!.n);
      } catch (e) { if (!missing(e)) throw e; ready = false; }
      return ok({ ready, open, fixed, server: await this.server() });
    });
  }
  async fixed(actorId: string, id: string): Promise<Out<{ fixed: true }>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.guard('problems.fixed', async () => { if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND'); const r = await this.pool.query(`UPDATE app_problems SET status = 'fixed', fixed_at = now(), fixed_by = $2 WHERE id = $1 AND status = 'open' RETURNING 1`, [id, actorId]); return r.rows[0] ? ok({ fixed: true as const }) : fail('NOT_FOUND'); });
  }
  /** What the server itself can and cannot do at this moment. Never a setting's value. */
  private async server(): Promise<ServerState[]> {
    const p = this.parts, t0 = performance.now(); await this.pool.query('SELECT 1'); const ms = Math.round(performance.now() - t0), mb = Math.round(process.memoryUsage().rss / 1048576), min = Math.round((Date.now() - this.started) / 60_000);
    const waiting = Number((await this.pool.query(`SELECT count(*)::int AS n FROM notification_outbox WHERE pushed_at IS NULL AND available_at < now() - interval '30 minutes' AND created_at > now() - interval '1 day'`)).rows[0]!.n);
    return [{ name: 'Database', ok: ms < 1500, say: `answers in ${ms} ms` }, { name: 'Server', ok: mb < 460, say: `awake for ${min} min, uses ${mb} of 512 MB` }, { name: 'Email', ok: p.mail, say: p.mail ? 'can send' : 'off' }, { name: 'Phone notices', ok: p.phonePush, say: p.phonePush ? 'can send' : 'off: FCM_SERVICE_ACCOUNT_JSON is missing' }, { name: 'Browser notices', ok: p.browserPush, say: p.browserPush ? 'can send' : 'off' },
      { name: 'Notices waiting', ok: waiting < 50, say: waiting ? `${waiting} not sent for over 30 min` : 'none stuck' }, { name: 'Document checks', ok: p.documents, say: p.documents ? 'on' : 'off' }, { name: 'File storage', ok: p.files, say: p.files ? 'on' : 'off' }];
  }
}
