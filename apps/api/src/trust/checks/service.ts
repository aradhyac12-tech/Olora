// Photo check, age check and document review. One state per dimension (trust_checks; identity stays in identity_checks), one-use live challenges, encrypted evidence that lives only while a person has to look at it.
// Principles kept here: software may say "same person as the profile photo"; only a person may confirm age or identity; doubt never becomes "verified"; nobody is refused by software.
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { PgQueryable } from '../../graph/pgStore.ts';
import { errFields, type Logger } from '../../introductions/logger.ts';
import { notify } from '../../account/events.ts';
import { asStr, fail, ok, sqlState, type Out, type SocialPool } from '../../social/db.ts';
import { jpegSize, MAX_PIXELS } from '../../vision/size.ts';
import { MAX_IMPORT_BYTES, pictureKind } from '../../vision/kind.ts';
import type { Cut, PictureIssue, PictureProblem } from '../../vision/prepare.ts';
import { NOTE_MS, PictureProofs, TICKET_MS, type PictureNote, type Side, type Source } from './source.ts';
import { PgRateLimiter } from '../../social/pgRateLimit.ts';
import { VisionBusy, type Vision } from '../../vision/client.ts';
import { BaseService, hasRole, iso, optStr, trustAudit, validIds, verificationEvent } from '../common.ts';
import { ageOn, IDENTITY_VALID_MONTHS, MIN_ADULT_AGE } from '../identity.ts';
import { matchLegalName, tokens } from '../idv/names.ts';
import { open as unseal, seal, type Keyring } from '../sealed.ts';
import { automatic, type AutoMode, type DocReport, followed, likeness, newSteps, samePersonThroughout, verdict, type FrameFacts, type Step } from './decide.ts';
import { adult, outOfDate, readZone, type Zone } from './mrz.ts';
import { cancelledList, type CancelledList, chipPhoto, chipZone, masterList, TRUST_LIST_DAYS, verifyChip, type ChipFiles, type MasterList, type TrustStore } from './chip.ts';
import { cancelledUrls, officialSources, type Sources } from './chipSources.ts';
import { sameState, twoLetters } from './country.ts';
import { documentClass, documentProfile, type DocProfile, type DocType } from './documents.ts';
import { readPage } from './page.ts';
import { readLicence } from './barcode.ts';
import { parseYmd, utcToday, cmp } from '../idv/age.ts';

export const CHECK_CONSENT = 'checks-v2'; // v2: software may confirm a document by itself
export const STEP_SECONDS = 40, SESSION_MINUTES = 4, CAPTURE_MINUTES = 60, WORK_MINUTES = 12, IMAGE_DAYS = 14, PHOTO_VALID_MONTHS = 12, MAX_FRAME_BYTES = 260 * 1024, MAX_DOC_BYTES = 1_400_000, REVIEW_AFTER_FAILURES = 2, CHIP_MINUTES = 15, DOC_SIDE = 400, IMPORTS_AT_ONCE = 2;
export type CheckStatus = 'not_started' | 'pending' | 'processing' | 'needs_action' | 'under_review' | 'verified' | 'rejected' | 'expired' | 'revoked';
export type Dimension = 'live' | 'photo' | 'age';
export const REJECT_REASONS = ['under_18', 'document_not_acceptable', 'document_looks_altered', 'person_mismatch', 'name_mismatch', 'document_already_used', 'suspected_fraud', 'other'] as const;
/** Does the account behind `document_prints o` still hold a confirmation from its document? If it was taken back, removed or ran out, the document is free again. A restricted account keeps it, so that a new account is no way around the restriction. */
const HOLDS = `(wcim_suspended(o.user_id) OR EXISTS (SELECT 1 FROM trust_checks t WHERE t.user_id = o.user_id AND t.dimension = 'age' AND t.status = 'verified' AND (t.expires_at IS NULL OR t.expires_at > now())) OR EXISTS (SELECT 1 FROM identity_checks i WHERE i.user_id = o.user_id AND i.status = 'verified' AND i.method = 'document_photo_review' AND i.expires_at > now()))`;
export const AGAIN_REASONS = ['picture_unclear', 'part_missing', 'document_expired', 'name_clarification', 'other'] as const;

export interface CheckView { status: CheckStatus; reason: string | null; verifiedAt: string | null; expiresAt: string | null; shown: boolean }
export interface ChecksView {
  available: { photo: boolean; document: boolean; /** May software confirm a document by itself? */ auto: AutoMode }; live: CheckView; photo: CheckView & { hasPhoto: boolean; canAskReview: boolean }; age: CheckView & { hold: boolean };
  identity: { status: CheckStatus; reason: string | null; verifiedAt: string | null; expiresAt: string | null };
  document: { id: string; status: string; reason: string | null; docType: string; country: string | null; wantsIdentity: boolean; canAppeal: boolean; /** Can its chip be read? */ hasChip: boolean; /** Only a clearer picture of the document is missing. */ livePassed: boolean; /** What software could read and compare, without the values. Null: not looked at yet. */ read: { name: boolean; birth: boolean; expiry: boolean; face: boolean } | null; /** What the passport chip said, or null when it was not read. */ chip: string | null; /** Why a person looks, where the member can do something about it. Warnings on the account are never told. */ tips: string[] } | null;
  session: { id: string; purpose: 'photo' | 'document'; status: string } | null;
}
export interface LiveView { id: string; status: 'open' | 'processing'; step: Step | null; n: number; of: number; expiresAt: string }
export interface CaseItem { id: string; kind: 'photo' | 'document'; displayName: string; username: string | null; docType: string | null; country: string | null; wantsIdentity: boolean; submittedAt: string; mine: boolean; taken: boolean; escalated: boolean; appeal: boolean }
export interface CaseDetail extends CaseItem { profile: DocProfile | null; report: Record<string, unknown>; legalName: string | null; appealNote: string | null; memberNote: string | null; /** The photo result is asked for too, not only "a live person". */ wantsPhoto: boolean; /** Where each document picture came from and what was done to it, as the server recorded it. */ sources: Partial<Record<'document' | 'document_back', { source: 'camera_capture' | 'gallery_import' | null; receivedAt: string | null; facts: Record<string, unknown> }>>; images: Partial<Record<'document' | 'document_back' | 'selfie' | 'selfie_2' | 'selfie_3' | 'tilt_1' | 'tilt_2' | 'tilt_3' | 'profile', string>>; signals: string[]; /** Another account is already confirmed with this document. */ taken: boolean; /** Which accounts used it. Only administrators see this. */ others: Array<{ userId: string; displayName: string; username: string | null; confirmed: boolean; blocked: boolean }>; deleteAt: string }
export type CaseDecision = { decision: 'approve'; dateOfBirth?: string; /** Read by the reviewer where software could not read the document. Used once. */ documentNumber?: string; expiryDate?: string; noExpiry?: boolean; dateChecked?: boolean; confirmed: string[]; identity?: boolean; expectedName?: string } | { decision: 'reject' | 'again'; reasonCode: string };

/** One picture from the gallery, ready to be looked at by its owner. `problem`: it cannot be used, and why. */
export type PictureView = { image: string; proof: string; width: number; height: number; issues: PictureIssue[] } | { problem: PictureProblem | 'busy' };
interface HowTaken { frontProof?: string | undefined; backProof?: string | undefined }
type Row = Record<string, unknown>;
const hex = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const jpegOk = (b: Buffer, max: number, minSide: number): boolean => { if (b.length < 1000 || b.length > max || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) return false; const s = jpegSize(b); return !!s && Math.min(s.width, s.height) >= minSide && s.width * s.height <= MAX_PIXELS; };
const tiltsOk = (t: Buffer[] = []): boolean => t.length <= 3 && t.every((b) => jpegOk(b, MAX_FRAME_BYTES, 300));
const missingTable = (e: unknown): boolean => ['42P01', '42703', '42883'].includes(sqlState(e) ?? '');
export interface ChipKey { number: string; dob: string; expiry: string }
export interface TrustListView { updating: boolean; problem: string | null; loaded: { signedBy: string; signer: string; certificates: number; at: string; old: boolean; countries: Array<{ code: string; certificates: number; /** Is this country's list of cancelled certificates here? */ cancelled: 'current' | 'old' | 'none' }> } | null }
/** Any order of the same words is the same name here; everything short of that is a person's decision. */
function compareName(n: string | null, zone: Zone | null): string | null {
  if (!n || !zone) return null; const t = tokens(n), a = [...t].sort().join(' '), b = tokens(`${zone.given} ${zone.surname}`).sort().join(' ');
  return a === b ? 'exact' : matchLegalName({ given: t.slice(0, -1).join(' ') || t[0] || '', family: t[t.length - 1] ?? '' }, { given: zone.given, family: zone.surname }, undefined);
}

/** Is the profile name the document's name, perhaps without middle names? At least two words, all on the document, with one of the family name and one of the given names among them. A single word, or a word the document does not have, is for a person. */
function nameFits(n: string, zone: Zone): boolean {
  const t = [...new Set(tokens(n))], g = tokens(zone.given), f = tokens(zone.surname); return t.length >= 2 && t.every((w) => g.includes(w) || f.includes(w)) && t.some((w) => f.includes(w)) && t.some((w) => g.includes(w));
}

/** For the member: which parts were read and agree. Never the values, and "false" only means that a person looks. */
function whatWasRead(k: Row): { name: boolean; birth: boolean; expiry: boolean; face: boolean } | null {
  const r = k.report as DocReport; if (!r.source && !r.chip) return null; const chip = r.chip === 'genuine' && r.chipSame !== false;
  return { name: r.nameFits === true, birth: r.adult === true || r.adult === false, expiry: r.expired === false || (chip && r.chipExpired === false), face: r.portrait === 'yes' || (chip && r.chipFace === 'yes') };
}

export class ChecksService extends BaseService {
  private readonly vision: Vision; private readonly ring: Keyring | null; private readonly fpKey: Buffer | null; private readonly clock: () => Date; private readonly sources: Sources;
  private readonly auto: AutoMode;
  /** Live pictures exist only here, in memory, for as long as the check needs them. */
  private readonly frames = new Map<string, { at: number; list: Buffer[] }>();
  /** Between reading the page and reading the chip: the chip's key (from the printed lines) and our one-time number. Only in memory. */
  private readonly chips = new Map<string, { at: number; caseId: string; key: ChipKey | null; challenge: Buffer | null }>();
  private readonly working = new Set<Promise<void>>(); private readonly proofs: PictureProofs | null; private importing = 0;
  constructor(pool: SocialPool, o: { vision: Vision; keyring: Keyring | null; fingerprintKey: Buffer | null; logger?: Logger; clock?: () => Date; sources?: Sources; /** May software confirm a document when nothing is in doubt? */ auto?: AutoMode }) { super(pool, o.logger); this.auto = o.auto ?? 'off'; this.vision = o.vision; this.ring = o.keyring; this.fpKey = o.fingerprintKey; this.clock = o.clock ?? (() => new Date()); this.sources = o.sources ?? officialSources; this.proofs = o.keyring ? new PictureProofs(o.keyring, this.clock) : null; }
  /** Tests and shutdown: waits for pictures being looked at. */
  async settled(): Promise<void> { while (this.working.size) await Promise.all([...this.working]); }

  // ------------------------------------------------------------------ state
  /** The only place a photo or age state changes. */
  private async set(c: PgQueryable, userId: string, dim: Dimension, to: Exclude<CheckStatus, 'not_started'>, x: { reason?: string | null; method?: string; sha?: string; hold?: boolean; actor?: string | null; event: string }): Promise<void> {
    const cur = await c.query(`SELECT status FROM trust_checks WHERE user_id = $1 AND dimension = $2 FOR UPDATE`, [userId, dim]), from = cur.rows[0] ? asStr(cur.rows[0].status) : null;
    if (!from) await c.query(`INSERT INTO trust_checks (user_id, dimension, status) VALUES ($1,$2,$3)`, [userId, dim, to === 'verified' ? 'processing' : to]);
    await c.query(`UPDATE trust_checks SET status = $3, reason_code = $4, method = COALESCE($5, method), photo_sha256 = CASE WHEN $2 = 'photo' THEN COALESCE($6, photo_sha256) END, age_hold = COALESCE($7, age_hold), updated_at = now(),
        verified_at = CASE WHEN $3 = 'verified' THEN now() ELSE verified_at END, expires_at = CASE WHEN $3 = 'verified' AND $2 <> 'age' THEN now() + make_interval(months => $8::int) ELSE expires_at END
      WHERE user_id = $1 AND dimension = $2`, [userId, dim, to, x.reason ?? null, x.method ?? null, x.sha ?? null, x.hold ?? null, PHOTO_VALID_MONTHS]);
    if (from !== to) await verificationEvent(c, { userId, dimension: dim, event: x.event, from, to, actorId: x.actor ?? null, reason: x.reason ?? null });
  }
  private async signal(c: PgQueryable, userId: string, kind: string): Promise<void> {
    await c.query(`INSERT INTO integrity_signals (user_id, kind) VALUES ($1,$2) ON CONFLICT (user_id, kind) WHERE seen_at IS NULL DO UPDATE SET n = integrity_signals.n + 1, last_at = now()`, [userId, kind]);
  }
  /** Live and photo results that are being worked on go back to the member. A result already confirmed is never taken away by a later attempt that failed. */
  private async needs(c: PgQueryable, userId: string, reason: string): Promise<void> {
    const r = await c.query(`SELECT dimension FROM trust_checks WHERE user_id = $1 AND dimension <> 'age' AND status IN ('processing','under_review')`, [userId]); for (const x of r.rows) await this.set(c, userId, asStr(x.dimension) as Dimension, 'needs_action', { reason, event: 'not_confirmed' });
  }
  private async statusOf(c: PgQueryable, userId: string, dim: Dimension): Promise<string> { const r = await c.query('SELECT status FROM trust_checks WHERE user_id = $1 AND dimension = $2', [userId, dim]); return r.rows[0] ? asStr(r.rows[0].status) : 'not_started'; }
  /** The birth date from the printed lines, only as a code bound to this case, to compare with the date the reviewer reads on the page. Two readings must agree. Removed with the decision. */
  private dobCode(caseId: string, d: { y: number; m: number; d: number }): string { return createHmac('sha256', this.fpKey!).update(`dob\0${caseId}\0${d.y}-${d.m}-${d.d}`).digest('hex'); }
  /** Things that ended because time passed. Every read does this first, so nothing can look current when it is not. */
  private async lapse(c: PgQueryable, userId: string): Promise<void> {
    const s = await c.query(`UPDATE live_sessions SET status = 'expired', result_code = CASE WHEN status = 'processing' THEN 'interrupted' ELSE 'too_slow' END, finished_at = now()
      WHERE user_id = $1 AND ((status = 'open' AND (expires_at <= now() OR step_deadline <= now())) OR (status = 'processing' AND created_at < now() - make_interval(mins => $2::int))) RETURNING id, purpose, result_code`, [userId, WORK_MINUTES]);
    for (const r of s.rows) { this.frames.delete(asStr(r.id)); if (r.result_code === 'interrupted' && r.purpose === 'photo') await this.needs(c, userId, 'interrupted'); }
    const p = await c.query(`SELECT dimension FROM trust_checks WHERE user_id = $1 AND dimension <> 'age' AND status = 'verified' AND expires_at <= now()`, [userId]);
    for (const r of p.rows) await this.set(c, userId, asStr(r.dimension) as Dimension, 'expired', { reason: 'too_old', event: 'expired' });
    const k = await c.query(`UPDATE review_cases SET status = CASE WHEN status = 'capturing' THEN 'cancelled' WHEN status = 'processing' THEN 'needs_action' ELSE 'expired' END, reason_code = CASE WHEN status = 'capturing' THEN 'not_finished' WHEN status = 'processing' THEN 'interrupted' ELSE 'not_reviewed_in_time' END, decided_at = now()
      WHERE user_id = $1 AND ((status = 'capturing' AND created_at < now() - make_interval(mins => $2::int)) OR (status = 'processing' AND COALESCE(submitted_at, created_at) < now() - make_interval(mins => $3::int)) OR (status = 'under_review' AND delete_images_at <= now())) RETURNING kind, reason_code`, [userId, CAPTURE_MINUTES, WORK_MINUTES]);
    for (const r of k.rows) if (r.kind === 'photo') await this.needs(c, userId, asStr(r.reason_code)); else await this.set(c, userId, 'age', 'needs_action', { reason: asStr(r.reason_code), event: 'lapsed' });
  }

  /** Documents need all three: something that opens pictures, the key that seals them, and the key that notices one document on two accounts and compares the two readings of a birth date. Without the last one those two promises would silently not be kept, so the check is not offered. */
  private get documents(): boolean { return this.vision.configured && this.ring !== null && this.fpKey !== null; }
  async get(userId: string): Promise<Out<ChecksView | null>> {
    if (!validIds(userId)) return fail('NOT_FOUND'); let current = true;
    try { await this.pool.query('SELECT member_note FROM review_cases LIMIT 0'); } catch (e) { if (missingTable(e)) return ok(null); throw e; } // database without migrations 0058 and 0059: the feature is simply not there
    try { await this.pool.query('SELECT k.issuing_country, f.source, f.facts, f.received_at FROM review_cases k, case_files f LIMIT 0'); } catch (e) { if (!missingTable(e)) throw e; current = false; } // without 0064 or 0065 a document could be photographed but not sent
    return this.tx<ChecksView | null>('checks.get', async (c) => {
      await this.lapse(c, userId);
      const checks = (await c.query(`SELECT * FROM trust_checks WHERE user_id = $1`, [userId])).rows as Row[], of = (d: string) => checks.find((r) => r.dimension === d);
      const view = (r: Row | undefined): CheckView => ({ status: (r ? asStr(r.status) : 'not_started') as CheckStatus, reason: optStr(r?.reason_code), verifiedAt: r?.status === 'verified' ? iso(r.verified_at) : null, expiresAt: r?.status === 'verified' ? iso(r.expires_at) : null, shown: r ? r.shown === true : true });
      const [avatar, cs, ses, idc] = [await c.query('SELECT 1 FROM user_avatars WHERE user_id = $1', [userId]), await c.query(`SELECT * FROM review_cases WHERE user_id = $1 AND kind = 'document' ORDER BY created_at DESC LIMIT 1`, [userId]),
        await c.query(`SELECT id, purpose, status FROM live_sessions WHERE user_id = $1 AND status IN ('open','processing')`, [userId]),
        await c.query(`SELECT status, reason_code, verified_at, expires_at FROM identity_checks WHERE user_id = $1`, [userId])];
      const d = cs.rows[0] as Row | undefined, i = idc.rows[0] as Row | undefined, s = ses.rows[0] as Row | undefined, open = d && ['capturing', 'processing', 'under_review'].includes(asStr(d.status));
      const ID: Record<string, CheckStatus> = { requested: 'pending', in_review: 'under_review', needs_info: 'needs_action', verified: 'verified', rejected: 'rejected', revoked: 'revoked', expired: 'expired', withdrawn: 'not_started' };
      const lapsed = i?.status === 'verified' && new Date(iso(i.expires_at)!).getTime() <= this.clock().getTime();
      let identity: ChecksView['identity'] = { status: i ? (lapsed ? 'expired' : ID[asStr(i.status)] ?? 'not_started') : 'not_started', reason: optStr(i?.reason_code), verifiedAt: i?.status === 'verified' ? iso(i.verified_at) : null, expiresAt: i?.status === 'verified' ? iso(i.expires_at) : null };
      if (identity.status !== 'verified' && d?.wants_identity === true && (open || d.status === 'needs_action')) identity = { status: d.status === 'capturing' ? 'pending' : asStr(d.status) as CheckStatus, reason: optStr(d.reason_code), verifiedAt: null, expiresAt: null };
      const age = of('age'), rejected = d?.status === 'rejected';
      return ok({ available: { photo: this.vision.configured, document: this.documents && current, auto: this.auto },
        live: view(of('live')), photo: { ...view(of('photo')), hasPhoto: !!avatar.rows[0], canAskReview: await this.mayAskReview(c, userId) }, age: { ...view(age), hold: age?.age_hold === true }, identity,
        document: d ? { id: asStr(d.id), status: asStr(d.status), reason: optStr(d.reason_code), docType: asStr(d.doc_type), country: optStr(d.issuing_country), hasChip: documentProfile(optStr(d.issuing_country) ?? '', asStr(d.doc_type))?.chip === true, wantsIdentity: d.wants_identity === true, canAppeal: rejected && !d.appeal_note, livePassed: (d.report as { livePassed?: boolean }).livePassed === true, read: whatWasRead(d), chip: open && typeof (d.report as { chip?: string }).chip === 'string' ? (d.report as { chip: string }).chip : null, tips: open ? ((d.report as { person?: string[] }).person ?? []).filter((t) => ['name_differs', 'not_camera', 'page_unclear', 'lines_unclear', 'face_unclear'].includes(t)) : [] } : null,
        session: s ? { id: asStr(s.id), purpose: asStr(s.purpose) as 'photo' | 'document', status: asStr(s.status) } : null });
    });
  }
  /** What other members may see. Current, still belonging to the photo on the profile, and not hidden by the owner. Never throws: a profile without it is still a profile. */
  async badges(ids: string[]): Promise<Map<string, PublicChecks>> { return publicChecks(this.pool, ids); }

  // ------------------------------------------------------------------ live pictures
  async startLive(userId: string, purpose: 'photo' | 'document'): Promise<Out<LiveView>> {
    if (!validIds(userId)) return fail('NOT_FOUND'); if (!this.vision.configured) return fail('REVIEW_UNAVAILABLE');
    return this.tx<LiveView>('checks.live.start', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`live:${userId}`]); await this.lapse(c, userId);
      let sha: string | null = null, caseId: string | null = null;
      if (purpose === 'photo') {
        const a = await c.query(`SELECT encode(sha256(image), 'hex') AS sha FROM user_avatars WHERE user_id = $1`, [userId]); sha = a.rows[0] ? asStr(a.rows[0].sha) : null; // no photo is fine: then only "a live person" is checked
        const [l, p] = [await this.statusOf(c, userId, 'live'), await this.statusOf(c, userId, 'photo')]; if (l === 'under_review' || p === 'under_review' || (l === 'verified' && (sha === null || p === 'verified'))) return fail('INVALID_STATE'); // waiting, or nothing left to confirm
      } else { const k = await c.query(`SELECT id FROM review_cases WHERE user_id = $1 AND kind = 'document' AND status = 'capturing'`, [userId]); if (!k.rows[0]) return fail('INVALID_STATE'); caseId = asStr(k.rows[0].id); }
      const old = await c.query(`UPDATE live_sessions SET status = 'cancelled', result_code = 'started_again', finished_at = now() WHERE user_id = $1 AND status = 'open' RETURNING id`, [userId]); for (const r of old.rows) this.frames.delete(asStr(r.id)); // starting again always wins over an unfinished one
      const steps = newSteps(), r = await c.query(`INSERT INTO live_sessions (user_id, purpose, case_id, steps, photo_sha256, step_deadline, expires_at) VALUES ($1,$2,$3,$4,$5, now() + make_interval(secs => $6::int), now() + make_interval(mins => $7::int)) RETURNING *`, [userId, purpose, caseId, steps, sha, STEP_SECONDS * 2, SESSION_MINUTES]);
      this.frames.set(asStr(r.rows[0]!.id), { at: Date.now(), list: [] });
      return ok(this.liveView(r.rows[0] as Row));
    }, fail('DUPLICATE_OPEN'));
  }
  /** Only the next movement is ever told. */
  private liveView(r: Row): LiveView { const steps = r.steps as Step[], n = Number(r.step), open = r.status === 'open'; return { id: asStr(r.id), status: open ? 'open' : 'processing', step: open ? steps[n] ?? null : null, n: Math.min(n + 1, steps.length), of: steps.length, expiresAt: iso(r.expires_at)! }; }

  async frame(userId: string, id: string, n: number, picture: Buffer, virtualCamera: boolean): Promise<Out<LiveView>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND'); if (!jpegOk(picture, MAX_FRAME_BYTES, 240)) return fail('INVALID_INPUT');
    const hash = hex(picture); let finished: Row | null = null, added = false;
    const out = await this.tx<LiveView>('checks.live.frame', async (c) => {
      await this.lapse(c, userId);
      const cur = await c.query(`SELECT * FROM live_sessions WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, userId]), s = cur.rows[0] as Row | undefined;
      if (!s) return fail('NOT_FOUND'); const sent = s.frame_hashes as string[]; if (Number(s.step) === n && sent[n - 1] === hash && (s.status === 'open' || s.status === 'processing')) return ok(this.liveView(s)); // the same picture sent again because the first answer was lost
      if (s.status !== 'open' || Number(s.step) !== n - 1) return fail('INVALID_STATE'); // each movement is answered once, in order
      const mem = this.frames.get(id); if (!mem || mem.list.length !== n - 1) { await this.failed(c, s, 'interrupted'); return ok({ ...this.liveView(s), status: 'processing', step: null }); } // the server restarted in between
      const again = await c.query(`SELECT 1 FROM live_sessions WHERE frame_hashes && ARRAY[$1]::text[] LIMIT 1`, [hash]);
      if (again.rows[0]) { await this.signal(c, userId, 'replayed_picture'); await this.failed(c, s, 'picture_reused'); return ok({ ...this.liveView(s), status: 'processing', step: null }); } // a camera never makes the same file twice
      if (virtualCamera) await this.signal(c, userId, 'virtual_camera');
      const last = n === (s.steps as string[]).length;
      const u = await c.query(`UPDATE live_sessions SET step = step + 1, frame_hashes = array_append(frame_hashes, $2), status = CASE WHEN $3 THEN 'processing' ELSE 'open' END, step_deadline = now() + make_interval(secs => $4::int),
          result_code = CASE WHEN $5 THEN 'virtual_camera' ELSE result_code END WHERE id = $1 RETURNING *`, [id, hash, last, STEP_SECONDS, virtualCamera]);
      mem.list.push(picture); added = true; const row = u.rows[0] as Row;
      if (last) { finished = row; if (row.purpose === 'photo') { if ((await this.statusOf(c, userId, 'live')) !== 'verified') await this.set(c, userId, 'live', 'processing', { event: 'submitted', actor: userId }); if (row.photo_sha256 && (await this.statusOf(c, userId, 'photo')) !== 'verified') await this.set(c, userId, 'photo', 'processing', { sha: asStr(row.photo_sha256), event: 'submitted', actor: userId }); } else await c.query(`UPDATE review_cases SET status = 'processing', submitted_at = now() WHERE id = $1`, [row.case_id]); }
      return ok(this.liveView(row));
    });
    if (!out.ok && added) this.frames.get(id)?.list.pop(); // the database said no after all
    if (out.ok && finished) { const row = finished as Row, w: Promise<void> = (row.purpose === 'photo' ? this.finishPhoto(row) : this.finishDocument(row)).catch((e) => this.broke(row, e)).finally(() => this.working.delete(w)); this.working.add(w); }
    return out;
  }
  async cancelLive(userId: string, id: string): Promise<Out<{ cancelled: true }>> {
    if (!validIds(userId, id)) return fail('NOT_FOUND'); this.frames.delete(id);
    return this.guard('checks.live.cancel', async () => { await this.pool.query(`UPDATE live_sessions SET status = 'cancelled', result_code = 'cancelled', finished_at = now() WHERE id = $1 AND user_id = $2 AND status = 'open'`, [id, userId]); return ok({ cancelled: true as const }); });
  }
  private async failed(c: PgQueryable, s: Row, code: string, score: number | null = null): Promise<void> {
    const userId = asStr(s.user_id); await c.query(`UPDATE live_sessions SET status = 'failed', result_code = $2, score = $3, finished_at = now() WHERE id = $1`, [s.id, code, score]);
    if (s.purpose === 'photo') for (const dim of (s.photo_sha256 ? ['live', 'photo'] : ['live']) as Dimension[]) {
      const st = await this.statusOf(c, userId, dim); if (st === 'verified' || st === 'under_review') continue; // a failed attempt never takes a confirmed result away
      await this.set(c, userId, dim, 'needs_action', { reason: code, event: 'not_confirmed', ...(dim === 'photo' ? { sha: asStr(s.photo_sha256) } : {}) });
    }
    else await c.query(`UPDATE review_cases SET status = 'capturing', reason_code = $2 WHERE id = $1 AND status IN ('capturing','processing')`, [s.case_id, code]);
    const n = await c.query(`SELECT count(*)::int AS n FROM live_sessions WHERE user_id = $1 AND status = 'failed' AND created_at > now() - interval '24 hours'`, [userId]); if (Number(n.rows[0]!.n) >= 4) await this.signal(c, userId, 'repeated_failures');
  }
  private async broke(s: Row, e: unknown): Promise<void> {
    this.log.error('checks.pictures.failed', errFields(e)); this.frames.delete(asStr(s.id));
    if (s.purpose === 'document') { const p = await this.pool.query(`SELECT status FROM live_sessions WHERE id = $1`, [s.id]).catch(() => null); if (p?.rows[0]?.status === 'passed') return this.stuck(asStr(s.user_id), asStr(s.case_id), e); }
    await this.tx('checks.pictures.failed', async (c) => { const cur = await c.query(`SELECT status FROM live_sessions WHERE id = $1 FOR UPDATE`, [s.id]); if (cur.rows[0]?.status === 'processing') await this.failed(c, s, e instanceof VisionBusy ? 'busy' : 'try_later'); return ok(null); });
  }

  /** For finding out why live checks fail: the reason, and for each movement: faces seen, brightness, turn and nearness against the first picture. No member, no picture, nothing that could recognise someone. */
  private explain(purpose: string, code: string, steps: Step[], f: FrameFacts[]): void { const b = f[0]; this.log.info('checks.live.not_confirmed', { purpose, code, pictures: f.map((x, i) => `${steps[i]}:${x.faces}:${Math.round(x.light)}:${(x.yaw - (b?.yaw ?? 0)).toFixed(2)}:${(x.eyes / (b?.eyes || 1)).toFixed(2)}`).join(' ') }); }
  private async finishPhoto(s: Row): Promise<void> {
    const id = asStr(s.id), userId = asStr(s.user_id), list = this.frames.get(id)!.list, av = await this.pool.query(`SELECT image FROM user_avatars WHERE user_id = $1`, [userId]), photo = av.rows[0]?.image as Buffer | undefined;
    const x = await this.vision.live(list, photo ?? null), v = verdict(s.steps as Step[], x, !!s.photo_sha256), suspicious = s.result_code === 'virtual_camera', done = !v.live && !suspicious && (v.photo === 'match' || v.code === 'no_photo');
    if (done) this.frames.delete(id); else this.frames.set(id, { at: Date.now(), list: list.slice(0, 3) }); // up to three pictures stay in memory for ten minutes, in case the person asks for a human
    await this.tx('checks.photo.finish', async (c) => {
      const cur = await c.query(`SELECT status FROM live_sessions WHERE id = $1 FOR UPDATE`, [id]); if (cur.rows[0]?.status !== 'processing') return ok(null);
      const now = await c.query(`SELECT encode(sha256(image), 'hex') AS sha FROM user_avatars WHERE user_id = $1 FOR UPDATE`, [userId]), sha = optStr(s.photo_sha256), same = sha !== null && now.rows[0]?.sha === sha;
      if (same && x.otherHash) await this.comparePictures(c, userId, sha, x.otherHash);
      if (v.live) { this.explain('photo', v.live, s.steps as Step[], x.frames); await this.failed(c, s, v.live); return ok(null); }
      if (suspicious) { await this.failed(c, s, 'needs_a_person', x.toProfile); return ok(null); }
      await c.query(`UPDATE live_sessions SET status = 'passed', score = $2, result_code = $3, finished_at = now() WHERE id = $1`, [id, x.toProfile, sha !== null && !same ? 'photo_changed' : v.code]);
      if ((await this.statusOf(c, userId, 'live')) !== 'verified') await this.set(c, userId, 'live', 'verified', { method: 'live_session', event: 'confirmed' });
      if (sha === null || (await this.statusOf(c, userId, 'photo')) !== 'processing') return ok(null); // no photo, or it was changed while we were looking: the database already ended that part
      if (same && v.photo === 'match') await this.set(c, userId, 'photo', 'verified', { method: 'live_photo', sha, event: 'confirmed' });
      else await this.set(c, userId, 'photo', 'needs_action', { reason: same ? v.code ?? 'not_sure' : 'photo_changed', event: 'not_confirmed' });
      return ok(null);
    });
  }
  /** The same picture on another account is a reason for a person to look. It is not proof of anything, and neither account is told. */
  private async comparePictures(c: PgQueryable, userId: string, sha: string, dhash: string): Promise<void> {
    const bits = [...dhash].map((h) => parseInt(h, 16).toString(2).padStart(4, '0')).join('');
    const same = await c.query(`SELECT 1 FROM user_avatars WHERE user_id <> $1 AND encode(sha256(image), 'hex') = $2 LIMIT 1`, [userId, sha]);
    if (same.rows[0]) await this.signal(c, userId, 'same_photo_file');
    else { const near = await c.query(`SELECT 1 FROM photo_prints WHERE user_id <> $1 AND bit_count(dhash # $2::bit(64)) <= 4 LIMIT 1`, [userId, bits]); if (near.rows[0]) await this.signal(c, userId, 'similar_photo'); }
    await c.query(`INSERT INTO photo_prints (user_id, sha256, dhash) VALUES ($1,$2,$3::bit(64)) ON CONFLICT (user_id) DO UPDATE SET sha256 = EXCLUDED.sha256, dhash = EXCLUDED.dhash, updated_at = now()`, [userId, sha, bits]);
  }

  /** What a reviewer may be asked: the last attempt did not confirm something, a person could, and its pictures are still in memory. A photo nobody can compare is not such a case. */
  private async mayAskReview(c: PgQueryable, userId: string): Promise<boolean> {
    if (!this.ring) return false;
    const r = await c.query(`SELECT id, status, result_code FROM live_sessions WHERE user_id = $1 AND purpose = 'photo' AND status IN ('failed','passed') AND created_at > now() - interval '24 hours' ORDER BY created_at DESC LIMIT 1`, [userId]), s = r.rows[0]; if (!s || !(this.frames.get(asStr(s.id))?.list.length)) return false;
    const [l, p] = [await this.statusOf(c, userId, 'live'), await this.statusOf(c, userId, 'photo')], code = optStr(s.result_code) ?? ''; if (l === 'under_review' || p === 'under_review' || (l !== 'needs_action' && p !== 'needs_action')) return false;
    if (['not_sure', 'glasses_glare', 'needs_a_person', 'movement_missed', 'eyes_covered', 'mouth_covered'].includes(code)) return true; if (code.startsWith('profile_') || ['picture_reused', 'interrupted', 'try_later', 'busy', 'photo_changed'].includes(code)) return false;
    const n = await c.query(`SELECT count(*)::int AS n FROM live_sessions WHERE user_id = $1 AND purpose = 'photo' AND status IN ('failed','passed') AND result_code IS NOT NULL AND created_at > now() - interval '24 hours'`, [userId]); return Number(n.rows[0]!.n) >= REVIEW_AFTER_FAILURES;
  }
  /** A person looks at up to three live pictures, and at the profile photo if there is one. Only when the member asks for it. */
  async askPhotoReview(userId: string, note: string | null): Promise<Out<{ sent: true }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<{ sent: true }>('checks.photo.review', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`live:${userId}`]); if (!(await this.mayAskReview(c, userId))) return fail('INVALID_STATE');
      const s = (await c.query(`SELECT id FROM live_sessions WHERE user_id = $1 AND purpose = 'photo' AND status IN ('failed','passed') ORDER BY created_at DESC LIMIT 1`, [userId])).rows[0]!, a = await c.query(`SELECT encode(sha256(image), 'hex') AS sha FROM user_avatars WHERE user_id = $1`, [userId]);
      const sha = a.rows[0] ? asStr(a.rows[0].sha) : null, list = this.frames.get(asStr(s.id))!.list, live = await this.statusOf(c, userId, 'live'), photo = await this.statusOf(c, userId, 'photo'), forPhoto = sha !== null && photo !== 'verified'; if (live === 'verified' && !forPhoto) return fail('INVALID_STATE');
      const k = await c.query(`INSERT INTO review_cases (user_id, kind, status, photo_sha256, member_note, consent_version, submitted_at, delete_images_at) VALUES ($1,'photo','under_review',$2,$3,$4, now(), now() + make_interval(days => $5::int)) RETURNING id`, [userId, forPhoto ? sha : null, note, CHECK_CONSENT, IMAGE_DAYS]), id = asStr(k.rows[0]!.id);
      for (const [i, b] of list.slice(0, 3).entries()) await this.store(c, id, i ? `selfie_${i + 1}` : 'selfie', b);
      if (live !== 'verified') await this.set(c, userId, 'live', 'under_review', { event: 'sent_to_reviewer', actor: userId }); if (forPhoto) await this.set(c, userId, 'photo', 'under_review', { sha: sha!, event: 'sent_to_reviewer', actor: userId });
      this.frames.delete(asStr(s.id)); await this.tellReviewers(c, id, userId); return ok({ sent: true as const });
    }, fail('DUPLICATE_OPEN'));
  }
  private async store(c: PgQueryable, caseId: string, kind: string, b: Buffer): Promise<void> {
    const v = this.ring!.current, s = seal(this.ring!.get(v)!, b, `${caseId}:${kind}`);
    await c.query(`INSERT INTO case_files (case_id, kind, blob, iv, tag, key_version) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (case_id, kind) DO UPDATE SET blob = EXCLUDED.blob, iv = EXCLUDED.iv, tag = EXCLUDED.tag, key_version = EXCLUDED.key_version`, [caseId, kind, s.blob, s.iv, s.tag, v]);
  }
  /** A document picture with the note about where it came from. What the app says about that is never asked: without a valid note of our own it counts as a gallery picture, the weaker of the two. */
  private async storeSide(c: PgQueryable, userId: string, caseId: string, side: Side, b: Buffer, proof: string | undefined): Promise<Source> {
    const kind = side === 'front' ? 'document' : 'document_back', found = this.noteOf(userId, side, b, proof), n = found && await this.once(c, `picture-note:${hex(Buffer.from(proof!))}`, caseId, NOTE_MS) ? found : null, size = jpegSize(b)!; await this.store(c, caseId, kind, b);
    await c.query(`UPDATE case_files SET source = $3, facts = $4::jsonb, received_at = now() WHERE case_id = $1 AND kind = $2`, [caseId, kind, n?.source ?? 'gallery_import', JSON.stringify({ ...(n?.facts ?? { note: 'none' }), width: size.width, height: size.height, sha256: hex(b) })]);
    if ((await c.query(`SELECT 1 FROM case_files f JOIN review_cases k ON k.id = f.case_id WHERE f.facts->>'sha256' = $1 AND k.user_id <> $2 LIMIT 1`, [hex(b), userId])).rows[0]) await this.signal(c, userId, 'replayed_picture'); // the very same file is waiting on another account
    return n?.source ?? 'gallery_import';
  }
  /** True the first time `what` is used, and again only for the same `owner` (a request repeated after a lost answer). Kept in the database, so it also holds after a restart and with several servers. Only one-way codes are written, and they go when they have run out. */
  private async once(c: PgQueryable, what: string, owner: string, ms: number): Promise<boolean> {
    const l = new PgRateLimiter(c), keep = ms + 5 * 60_000; if ((await l.hit(what, 1, keep)).ok) { await l.hit(`${what}:${owner}`, 1, keep); return true; } return l.blocked(`${what}:${owner}`, 1);
  }
  private noteOf(userId: string, side: Side, b: Buffer, proof: string | undefined): PictureNote | null { return proof && this.proofs ? this.proofs.read(userId, side, proof, hex(b)) : null; }
  /** The very same pictures as in this case? Then a request is a repeat after a lost answer. */
  private async samePictures(c: PgQueryable, caseId: string, front: Buffer | null, back: Buffer | null): Promise<boolean> {
    const have = new Map((await c.query(`SELECT kind, facts->>'sha256' AS sha FROM case_files WHERE case_id = $1 AND kind IN ('document','document_back')`, [caseId])).rows.map((r) => [asStr(r.kind), optStr(r.sha)]));
    return (!front || have.get('document') === hex(front)) && (!back || have.get('document_back') === hex(back));
  }

  // ------------------------------------------------------------------ one document picture, before it is sent
  /** From the gallery. The file is opened by the picture worker, never kept, and its place, time and other text are dropped. Uploading is not verifying: nothing about the member changes here. */
  async importPicture(userId: string, side: Side, file: Buffer, how: { turns: number; cut: Cut | null }): Promise<Out<PictureView>> {
    if (!validIds(userId)) return fail('NOT_FOUND'); if (!this.documents || !this.proofs) return fail('REVIEW_UNAVAILABLE');
    if (file.length > MAX_IMPORT_BYTES) return ok({ problem: 'too_large' as const }); if (!pictureKind(file)) return ok({ problem: 'unsupported' as const });
    if (this.importing >= IMPORTS_AT_ONCE) return ok({ problem: 'busy' as const }); this.importing++; // large files: only two wait in memory at a time
    try {
      const p = await this.vision.prepare(file, how); if (!p.ok) return ok({ problem: p.problem }); const jpeg = Buffer.from(p.jpeg);
      const facts = { format: p.kind, fromWidth: p.from.width, fromHeight: p.from.height, ...(p.upright ? { upright: true } : {}), ...(p.smaller ? { smaller: true } : {}), ...(how.turns ? { turned: true } : {}), ...(how.cut ? { cut: true } : {}), ...(p.program ? { program: true } : {}), ...(p.issues.length ? { issues: p.issues } : {}) };
      return ok({ image: jpeg.toString('base64'), proof: this.proofs.write(userId, side, { source: 'gallery_import', sha256: hex(jpeg), facts }), width: p.width, height: p.height, issues: p.issues });
    } catch (e) { if (e instanceof VisionBusy) return ok({ problem: 'busy' as const }); this.log.error('checks.import.failed', errFields(e)); return ok({ problem: 'corrupt' as const }); } finally { this.importing--; }
  }
  /** The camera of Olora is about to open. The ticket is for this member and side, once, for ten minutes. */
  openCamera(userId: string, side: Side): Out<{ ticket: string }> { return !validIds(userId) ? fail('NOT_FOUND') : !this.documents || !this.proofs ? fail('REVIEW_UNAVAILABLE') : ok({ ticket: this.proofs.ticket(userId, side) }); }
  /** The picture was taken: its SHA-256 is fixed now, so a different file sent later does not count as this one. It shows the way a picture came, not that a changed app could not have used this way. */
  async cameraTook(userId: string, side: Side, ticket: string, sha256: string): Promise<Out<{ proof: string }>> {
    if (!validIds(userId)) return fail('NOT_FOUND'); const p = this.proofs; if (!p) return fail('REVIEW_UNAVAILABLE'); const n = p.ticketNumber(userId, side, ticket); if (!n) return fail('EXPIRED');
    return this.guard('checks.camera.taken', async () => (await this.once(this.pool, `camera-ticket:${n}`, sha256, TICKET_MS)) ? ok({ proof: p.taken(userId, side, sha256) }) : fail('EXPIRED'));
  }
  private async storeTilts(c: PgQueryable, id: string, tilts: Buffer[] = []): Promise<void> { await c.query(`DELETE FROM case_files WHERE case_id = $1 AND kind LIKE 'tilt%'`, [id]); for (const [i, b] of tilts.entries()) await this.store(c, id, `tilt_${i + 1}`, b); }
  private async tellReviewers(c: PgQueryable, caseId: string, except: string): Promise<void> { const r = await c.query(`SELECT DISTINCT user_id FROM staff_roles WHERE role IN ('admin','identity_reviewer') AND user_id <> $1 LIMIT 20`, [except]); for (const x of r.rows) await notify(c, 'check_waiting', asStr(x.user_id), caseId); }

  // ------------------------------------------------------------------ documents
  async submitDocument(userId: string, d: { docType: DocType; country: string; front: Buffer; back: Buffer | null; legalName: string | null; appeal: string | null; tilts?: Buffer[] } & HowTaken): Promise<Out<{ id: string }>> {
    if (!validIds(userId)) return fail('NOT_FOUND'); if (!this.documents) return fail('REVIEW_UNAVAILABLE');
    const profile = documentProfile(d.country, d.docType); if (!jpegOk(d.front, MAX_DOC_BYTES, DOC_SIDE) || (d.back && !jpegOk(d.back, MAX_DOC_BYTES, DOC_SIDE)) || !profile || (profile.back !== !!d.back) || !tiltsOk(d.tilts)) return fail('INVALID_INPUT'); if (d.back && hex(d.front) === hex(d.back)) return fail('SAME_PICTURE');
    const name = d.legalName ? d.legalName.normalize('NFC').replace(/\s+/g, ' ').trim() : null; if (name !== null && (tokens(name).length < 1 || name.length > 120)) return fail('INVALID_INPUT');
    return this.tx<{ id: string }>('checks.document.submit', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`live:${userId}`]); await this.lapse(c, userId);
      const open = await c.query(`SELECT * FROM review_cases WHERE user_id = $1 AND kind = 'document' AND status IN ('capturing','processing','under_review')`, [userId]);
      if (open.rows[0] && open.rows[0].status !== 'capturing') return fail('DUPLICATE_OPEN');
      const was = open.rows[0] as Row | undefined; if (was && was.doc_type === d.docType && was.issuing_country === d.country && this.readName(was) === name && optStr(was.appeal_note) === d.appeal && was.reason_code === null && await this.samePictures(c, asStr(was.id), d.front, d.back)) return ok({ id: asStr(was.id) }); // sent again because the first answer was lost
      if (open.rows[0]) await c.query(`UPDATE review_cases SET status = 'cancelled', reason_code = 'started_again', decided_at = now() WHERE id = $1`, [open.rows[0].id]);
      const age = await c.query(`SELECT status FROM trust_checks WHERE user_id = $1 AND dimension = 'age'`, [userId]), idc = await c.query(`SELECT 1 FROM identity_checks WHERE user_id = $1 AND status = 'verified' AND expires_at > now()`, [userId]);
      if (age.rows[0]?.status === 'verified' && (name === null || idc.rows[0])) return fail('INVALID_STATE'); // nothing left to confirm
      const last = (await c.query(`SELECT status, reviewer_id, appeal_note, decided_at > now() - interval '24 hours' AS recent FROM review_cases WHERE user_id = $1 AND kind = 'document' AND status IN ('approved','rejected') ORDER BY decided_at DESC LIMIT 1`, [userId])).rows[0];
      if (d.appeal && (last?.status !== 'rejected' || last.appeal_note !== null)) return fail('INVALID_STATE'); if (!d.appeal && last?.status === 'rejected' && last.recent === true) return fail('COOLDOWN');
      const id = asStr((await c.query('SELECT gen_random_uuid() AS id')).rows[0]!.id), v = this.ring!.current, s = name ? seal(this.ring!.get(v)!, Buffer.from(name), `${id}:name`) : null;
      await c.query(`INSERT INTO review_cases (id, user_id, kind, status, doc_type, wants_identity, sealed_name, name_iv, name_tag, key_version, appeal_note, previous_reviewer_id, consent_version, delete_images_at, report, issuing_country)
        VALUES ($1,$2,'document','capturing',$3,$4,$5,$6,$7,$8,$9,$10,$11, now() + make_interval(days => $12::int), $13::jsonb, $14)`, [id, userId, d.docType, name !== null, s?.blob ?? null, s?.iv ?? null, s?.tag ?? null, v, d.appeal, d.appeal ? last!.reviewer_id : null, CHECK_CONSENT, IMAGE_DAYS, '{}', d.country]);
      const way = await this.storeSide(c, userId, id, 'front', d.front, d.frontProof); if (d.back) await this.storeSide(c, userId, id, 'back', d.back, d.backProof); await this.storeTilts(c, id, way === 'camera_capture' ? d.tilts : []); // tilting only means something with the camera
      if (age.rows[0]?.status !== 'verified') await this.set(c, userId, 'age', 'pending', { event: d.appeal ? 'appealed' : 'started', actor: userId });
      return ok({ id });
    }, fail('DUPLICATE_OPEN'));
  }
  /** One clearer picture for a case that is waiting for it. The live pictures and the other side stay. */
  async againDocument(userId: string, front: Buffer | null, back: Buffer | null, tilts: Buffer[] = [], how: HowTaken = {}): Promise<Out<{ sent: true }>> {
    if (!validIds(userId)) return fail('NOT_FOUND'); if (!this.documents) return fail('REVIEW_UNAVAILABLE'); if ((!front && !back) || [front, back].some((b) => b && !jpegOk(b, MAX_DOC_BYTES, DOC_SIDE)) || !tiltsOk(tilts)) return fail('INVALID_INPUT'); if (front && back && hex(front) === hex(back)) return fail('SAME_PICTURE');
    let id = '', repeat = false; const out = await this.tx<{ sent: true }>('checks.document.again', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`live:${userId}`]); await this.lapse(c, userId);
      const k = (await c.query(`SELECT id, status, doc_type, issuing_country FROM review_cases WHERE user_id = $1 AND kind = 'document' AND status IN ('capturing','processing','under_review') AND (report->>'livePassed' = 'true' OR report ? 'live') FOR UPDATE`, [userId])).rows[0];
      if (k && k.status !== 'capturing' && await this.samePictures(c, asStr(k.id), front, back)) { repeat = true; return ok({ sent: true as const }); } // the first answer was lost
      if (!k || k.status !== 'capturing' || (back && !documentProfile(asStr(k.issuing_country), asStr(k.doc_type))?.back)) return fail('INVALID_STATE');
      id = asStr(k.id); if (front) { const way = await this.storeSide(c, userId, id, 'front', front, how.frontProof); await this.storeTilts(c, id, way === 'camera_capture' ? tilts : []); } if (back) await this.storeSide(c, userId, id, 'back', back, how.backProof); await c.query(`UPDATE review_cases SET status = 'processing', submitted_at = now() WHERE id = $1`, [id]); return ok({ sent: true as const });
    });
    if (out.ok && !repeat) { const w: Promise<void> = this.readDocument(userId, id).catch((e) => this.stuck(userId, id, e)).finally(() => this.working.delete(w)); this.working.add(w); }
    return out;
  }
  private async stuck(userId: string, caseId: string, e: unknown): Promise<void> {
    this.log.error('checks.document.failed', errFields(e)); await this.tx('checks.document.stuck', async (c) => { const r = await c.query(`UPDATE review_cases SET status = 'capturing', reason_code = $2 WHERE id = $1 AND status = 'processing' RETURNING 1`, [caseId, e instanceof VisionBusy ? 'busy' : 'try_later']); if (r.rows[0] && (await this.statusOf(c, userId, 'age')) !== 'verified') await this.set(c, userId, 'age', 'needs_action', { reason: 'try_later', event: 'interrupted' }); return ok(null); });
  }
  async cancelDocument(userId: string): Promise<Out<{ cancelled: true }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<{ cancelled: true }>('checks.document.cancel', async (c) => {
      const r = await c.query(`UPDATE review_cases SET status = 'cancelled', reason_code = 'cancelled', decided_at = now() WHERE user_id = $1 AND kind = 'document' AND status IN ('capturing','under_review') RETURNING id`, [userId]); if (!r.rows[0]) return fail('INVALID_STATE');
      const s = await c.query(`UPDATE live_sessions SET status = 'cancelled', result_code = 'cancelled', finished_at = now() WHERE case_id = $1 AND status = 'open' RETURNING id`, [r.rows[0].id]); for (const x of s.rows) this.frames.delete(asStr(x.id));
      const a = await c.query(`SELECT status FROM trust_checks WHERE user_id = $1 AND dimension = 'age'`, [userId]); if (a.rows[0] && a.rows[0].status !== 'verified') await this.set(c, userId, 'age', 'needs_action', { reason: 'cancelled', event: 'cancelled', actor: userId });
      return ok({ cancelled: true as const });
    });
  }
  private read(caseId: string, f: Row): Buffer { const k = this.ring?.get(Number(f.key_version)); if (!k) throw new Error('evidence key missing'); return unseal(k, { blob: f.blob as Buffer, iv: f.iv as Buffer, tag: f.tag as Buffer }, `${caseId}:${asStr(f.kind)}`); }
  private readName(k: Row): string | null { const key = k.sealed_name ? this.ring?.get(Number(k.key_version)) : null; return key ? unseal(key, { blob: k.sealed_name as Buffer, iv: k.name_iv as Buffer, tag: k.name_tag as Buffer }, `${asStr(k.id)}:name`).toString('utf8') : null; }

  private async finishDocument(s: Row): Promise<void> {
    const sid = asStr(s.id), userId = asStr(s.user_id), caseId = asStr(s.case_id), list = this.frames.get(sid)!.list, steps = s.steps as Step[];
    const x = await this.vision.live(list, null), miss = followed(steps, x.frames) ?? (samePersonThroughout(x) ? null : 'face_changed');
    if (miss) { this.explain('document', miss, steps, x.frames); this.frames.delete(sid); await this.tx('checks.document.live', async (c) => { await this.failed(c, s, miss); return ok(null); }); return; } // the document stays; only the live pictures are taken again
    const odd = s.result_code === 'virtual_camera';
    const go = await this.tx<boolean>('checks.document.livepassed', async (c) => { const k = await c.query(`SELECT status FROM review_cases WHERE id = $1 FOR UPDATE`, [caseId]); await c.query(`UPDATE live_sessions SET status = 'passed', finished_at = now() WHERE id = $1`, [sid]); if (k.rows[0]?.status !== 'processing') return ok(false); await this.store(c, caseId, 'selfie', list[0]!); await c.query(`UPDATE review_cases SET report = report || jsonb_build_object('live', $2::text, 'livePassed', true) WHERE id = $1`, [caseId, odd ? 'unusual_camera' : 'followed']); return ok(true); });
    this.frames.delete(sid); if (go.ok && go.value) await this.readDocument(userId, caseId);
  }
  /** Reads the document of a case whose live pictures already passed. Runs again after a clearer picture, without asking for the face again. */
  private async readDocument(userId: string, caseId: string): Promise<void> {
    const rows = (await this.pool.query('SELECT * FROM case_files WHERE case_id = $1', [caseId])).rows as Row[], file = (k: string) => { const f = rows.find((r) => r.kind === k); return f ? this.read(caseId, f) : null; }, front = file('document'), selfie = file('selfie'); if (!front || !selfie) throw new Error('case without pictures');
    const kind = (await this.pool.query('SELECT doc_type, issuing_country FROM review_cases WHERE id = $1', [caseId])).rows[0]!, profile = documentProfile(asStr(kind.issuing_country), asStr(kind.doc_type)); if (!profile) throw new Error('document without a profile');
    const f = await this.vision.document(front, file('document_back'), selfie, ['tilt_1', 'tilt_2', 'tilt_3'].map(file).filter((b): b is Buffer => b !== null), { lines: profile.lines !== 'none', barcode: profile.barcode !== null }), z = readZone(profile.lines === 'none' ? '' : f.text, this.clock()), zone = z.ok ? z.zone : profile.barcode && f.barcode ? readLicence(f.barcode, profile.country) : null, page = zone ? null : readPage(f.page ?? [], profile), said = zone ?? page?.zone ?? null; // `said` may be read from the plain text of the page: good enough to agree with everything else, never to overrule a person
    await this.tx('checks.document.finish', async (c) => {
      const cur = await c.query(`SELECT * FROM review_cases WHERE id = $1 FOR UPDATE`, [caseId]), k = cur.rows[0] as Row | undefined, u = await c.query(`SELECT display_name FROM users WHERE id = $1`, [userId]); if (!k || k.status !== 'processing') return ok(null);
      const had = k.report as { live?: string; again?: number }, tries = had.again ?? 0;
      const back = (code: string) => c.query(`UPDATE review_cases SET status = 'needs_action', reason_code = $2, decided_at = now() WHERE id = $1`, [caseId, code]), age = async (to: 'needs_action' | 'under_review', reason: string | null, hold?: boolean) => { const a = await c.query(`SELECT status FROM trust_checks WHERE user_id = $1 AND dimension = 'age'`, [userId]); if (a.rows[0]?.status !== 'verified' || hold) await this.set(c, userId, 'age', to, { reason, hold, event: to === 'under_review' ? 'sent_to_reviewer' : 'not_accepted' }); };
      if (!f.readable) { await back('document_unreadable'); await age('needs_action', 'document_unreadable'); return ok(null); }
      if (zone && outOfDate(zone, this.clock())) { await back('document_expired'); await age('needs_action', 'document_expired'); return ok(null); }
      // Unclear is not wrong. Up to twice the person is asked for one better picture and everything else is kept; after that a reviewer looks at what there is.
      const unclear = f.sidesAlike || (f.linesInFront && !f.portrait) ? 'wrong_side' : !zone && profile.barcode ? 'barcode_unreadable' : !zone && (profile.lines === 'always' || z.ok === false && z.reason === 'zone_unclear') ? 'lines_unreadable' : !f.portrait || (f.portraitPoor && likeness(f.toSelfie) !== 'yes') ? 'portrait_unclear' : !said && this.auto === 'on' && profile.type === 'driving_licence' && !profile.barcode && tries === 0 ? 'page_unreadable' : null; // one better picture may spare the wait for a person
      if (unclear) this.log.info('checks.document.unclear', { code: unclear, tries, lines: z.ok ? 'read' : z.reason, portrait: f.portrait, poor: f.portraitPoor === true }); if (unclear && tries < 2) { await c.query(`UPDATE review_cases SET status = 'capturing', reason_code = $2, report = report || jsonb_build_object('again', $3::int), created_at = now() WHERE id = $1`, [caseId, unclear, tries + 1]); await age('needs_action', unclear); return ok(null); }
      const typed = this.readName(k), same = zone ? await this.print(c, userId, this.printOf(zone)) : page && this.fpKey ? await this.print(c, userId, this.printCode(documentClass(profile.type), profile.country, page.zone.number)) : false;
      const isAdult = said ? adult(said, this.clock()) : null, report = { lines: zone ? 'read' : z.ok ? 'read' : profile.lines === 'none' ? 'none' : z.reason === 'no_zone' ? 'none' : 'unclear', adult: isAdult, legalName: compareName(typed, said), profileName: compareName(asStr(u.rows[0]!.display_name), said), portrait: !f.portrait ? 'none' : f.portraitPoor && likeness(f.toSelfie) !== 'yes' ? 'poor' : likeness(f.toSelfie), nameFits: said ? nameFits(asStr(u.rows[0]!.display_name), said) : false, ...(said ? { expired: outOfDate(said, this.clock()) } : {}), usedElsewhere: same, live: had.live ?? 'followed', source: !zone ? (page ? 'page' : 'none') : zone.format === 'AAMVA' ? 'barcode' : 'lines', ...(zone ? { stateSame: sameState(zone.country, profile.country), kindSame: this.zoneClass(zone) === documentClass(profile.type) } : page ? { stateSame: page.state, kindSame: page.kind } : {}), printed: f.printed ?? null, colourless: f.colourless === true, secondPhoto: f.secondPhoto ?? 'none', tilted: f.tilted ?? 'none', ...(f.sidesAlike ? { sidesAlike: true } : {}), // a poor printed photo is "cannot tell", never "someone else"
        ...(this.fpKey ? zone ? { dob: this.dobCode(caseId, zone.dob) } : { dates: [...new Set((f.dates ?? []).slice(0, 40).map((d) => this.dobCode(caseId, d)))] } : {}) };
      await c.query(`UPDATE review_cases SET status = 'under_review', report = $2::jsonb, reason_code = NULL, submitted_at = now(), delete_images_at = now() + make_interval(days => $3::int) WHERE id = $1`, [caseId, JSON.stringify(report), IMAGE_DAYS]);
      await age('under_review', null, isAdult === false ? true : undefined); // a document that says "under 18" closes everything involving other members at once; a person then decides
      if (zone && profile.chip) { const two = (n: number) => String(n % 100).padStart(2, '0'), day = (d: { y: number; m: number; d: number }) => two(d.y) + two(d.m) + two(d.d); this.chips.set(userId, { at: Date.now(), caseId, key: { number: zone.number, dob: day(zone.dob), expiry: day(zone.expiry) }, challenge: null }); }
      if (!(await this.byItself(c, userId, caseId))) await this.tellReviewers(c, caseId, userId);
      return ok(null);
    });
  }
  // ------------------------------------------------------------------ confirming: the same two steps for a reviewer and for software
  /** One document confirms one account. Asked now, not of the report: the other account may have been confirmed after this case was read. Null = done. */
  private async confirmAge(c: PgQueryable, k: Row, actorId: string | null): Promise<'IDENTITY_TAKEN' | 'INVALID_STATE' | null> {
    const userId = asStr(k.user_id);
    await c.query(`UPDATE document_prints o SET approved = false FROM document_prints p WHERE p.user_id = $1 AND p.created_at >= $2 AND o.fingerprint = p.fingerprint AND o.user_id <> p.user_id AND o.approved AND NOT ${HOLDS}`, [userId, k.created_at]);
    const print = await c.query(`UPDATE document_prints p SET approved = true WHERE p.user_id = $1 AND p.created_at >= $2 AND NOT EXISTS (SELECT 1 FROM document_prints o WHERE o.fingerprint = p.fingerprint AND o.approved AND o.user_id <> p.user_id) RETURNING 1`, [userId, k.created_at]);
    if (!print.rows[0]) return (await c.query(`SELECT 1 FROM document_prints WHERE user_id = $1 AND created_at >= $2 LIMIT 1`, [userId, k.created_at])).rows[0] ? 'IDENTITY_TAKEN' : 'INVALID_STATE';
    const a = await c.query(`SELECT status FROM trust_checks WHERE user_id = $1 AND dimension = 'age'`, [userId]); if (a.rows[0]?.status !== 'verified') await this.set(c, userId, 'age', 'verified', { method: 'document_review', hold: false, event: 'approve', actor: actorId }); return null;
  }
  private async confirmIdentity(c: PgQueryable, k: Row, name: string, actorId: string | null): Promise<void> {
    const userId = asStr(k.user_id), i = await c.query(`SELECT status FROM identity_checks WHERE user_id = $1 FOR UPDATE`, [userId]), from = i.rows[0] ? asStr(i.rows[0].status) : 'none';
    await c.query(`INSERT INTO identity_checks (user_id, status, method, checks, verified_name, reviewer_id, requested_at, decided_at, verified_at, expires_at) VALUES ($1,'verified','document_photo_review', ARRAY['document_photo_reviewed','selfie_matches_document','name_matches_profile'] || $6::text[], $2, $3, $4, now(), now(), now() + make_interval(months => $5::int))
      ON CONFLICT (user_id) DO UPDATE SET status = 'verified', method = EXCLUDED.method, provider = NULL, checks = EXCLUDED.checks, verified_name = EXCLUDED.verified_name, reviewer_id = EXCLUDED.reviewer_id, reason_code = NULL, decided_at = now(), verified_at = now(), expires_at = EXCLUDED.expires_at, updated_at = now()`, [userId, name, actorId, k.submitted_at, IDENTITY_VALID_MONTHS, actorId ? [] : ['by_software']]);
    await verificationEvent(c, { userId, dimension: 'identity', event: 'approve', from, to: 'verified', actorId });
  }
  /** Confirms a waiting document case without a reviewer when `automatic` finds nothing in doubt. True when it did. Otherwise the case keeps why not, for the reviewer. */
  private async byItself(c: PgQueryable, userId: string, caseId: string): Promise<boolean> {
    if (this.auto === 'off' || !this.fpKey) return false;
    const k = (await c.query(`SELECT * FROM review_cases WHERE id = $1 FOR UPDATE`, [caseId])).rows[0] as Row | undefined; if (!k || k.status !== 'under_review' || k.consent_version !== CHECK_CONSENT) return false; // whoever agreed to the older text was told that a person decides
    const x = (await c.query(`SELECT u.display_name, u.account_status = 'active' AND NOT wcim_suspended(u.id) AS fine, (SELECT count(*) FROM case_files f WHERE f.case_id = $2 AND f.kind IN ('document','document_back') AND f.source IS DISTINCT FROM 'camera_capture') = 0 AS camera,
        EXISTS (SELECT 1 FROM trust_checks t WHERE t.user_id = u.id AND t.dimension = 'age' AND t.age_hold) OR EXISTS (SELECT 1 FROM review_cases r WHERE r.user_id = u.id AND r.kind = 'document' AND r.status = 'rejected') OR EXISTS (SELECT 1 FROM verification_events e WHERE e.user_id = u.id AND e.dimension IN ('age','identity') AND e.to_status IN ('revoked','rejected')) AS history,
        EXISTS (SELECT 1 FROM integrity_signals s WHERE s.user_id = u.id AND s.seen_at IS NULL AND s.kind NOT IN ('repeated_failures','similar_photo','photo_changed_after_check')) AS warned FROM users u WHERE u.id = $1`, [userId, caseId])).rows[0] as Row;
    const v = automatic(k.report as DocReport, { wantsIdentity: k.wants_identity === true, camera: x.camera === true, history: x.history === true || !!k.appeal_note || x.fine !== true, warned: x.warned === true }, this.auto);
    const later = async (why: string[]): Promise<false> => { await c.query(`UPDATE review_cases SET report = report || jsonb_build_object('person', $2::jsonb) WHERE id = $1`, [caseId, JSON.stringify(why)]); return false; };
    if ('why' in v) return later(v.why);
    await c.query('SAVEPOINT by_itself'); let taken: unknown = null; try { taken = await this.confirmAge(c, k, null); } catch (e) { if ((e as { code?: string }).code !== '23505') throw e; taken = 'IDENTITY_TAKEN'; } // two accounts, one document, the same moment
    if (taken) { await c.query('ROLLBACK TO SAVEPOINT by_itself'); return later(['used_elsewhere']); }
    if (k.wants_identity === true) await this.confirmIdentity(c, k, asStr(x.display_name), null);
    await c.query(`UPDATE review_cases SET status = 'approved', decided_at = now(), report = (report - 'dob' - 'dates' - 'person') || jsonb_build_object('auto', $2::text) WHERE id = $1`, [caseId, v.by]); // a database trigger deletes the pictures and the typed name now
    await trustAudit(c, 'check_approved', null, 'review_case', caseId, { kind: 'document', from: 'under_review', to: 'approved', by: v.by }); await notify(c, 'check_decided', userId, caseId); return true;
  }

  /** Remembers a document as a keyed one-way code. True when another account used the same one. */
  private async print(c: PgQueryable, userId: string, fp: string): Promise<boolean> {
    if (!this.fpKey) return false;
    await c.query(`INSERT INTO document_prints (fingerprint, user_id) VALUES ($1,$2) ON CONFLICT (fingerprint, user_id) DO UPDATE SET created_at = now()`, [fp, userId]); // seen again now: a second attempt with the same document can still be the one that is approved
    const same = !!(await c.query(`SELECT 1 FROM document_prints WHERE fingerprint = $1 AND user_id <> $2 LIMIT 1`, [fp, userId])).rows[0]; if (same) await this.signal(c, userId, 'document_on_other_account'); return same;
  }
  private zoneClass(z: Zone): 'P' | 'C' | 'D' { return z.format === 'TD3' ? 'P' : z.format === 'AAMVA' ? 'D' : 'C'; }
  private printOf(z: Zone): string { return this.fpKey ? this.printCode(this.zoneClass(z), twoLetters(z.country) || z.country, z.number) : ''; }
  private printCode(kind: string, country: string, number: string): string { return createHmac('sha256', this.fpKey!).update(`document\0${kind}\0${country}\0${number}`).digest('hex'); }

  // ------------------------------------------------------------------ the passport chip: optional, read by the Android app, judged here
  /** A one-time number for the chip to sign, and the key to the chip if the page was read a moment ago (otherwise the member types the three values, which stay on the phone). */
  async startChip(userId: string): Promise<Out<{ challenge: string; key: ChipKey | null }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('checks.chip.start', async () => {
      const k = await this.pool.query(`SELECT id, doc_type, issuing_country FROM review_cases WHERE user_id = $1 AND kind = 'document' AND status = 'under_review' AND COALESCE(report->>'chip', '') <> 'genuine'`, [userId]); if (!k.rows[0] || !this.fpKey || !documentProfile(asStr(k.rows[0].issuing_country), asStr(k.rows[0].doc_type))?.chip) return fail('INVALID_STATE');
      const caseId = asStr(k.rows[0].id), m = this.chips.get(userId), key = m && m.caseId === caseId && Date.now() - m.at < CHIP_MINUTES * 60_000 ? m.key : null, challenge = randomBytes(8); this.chips.set(userId, { at: Date.now(), caseId, key, challenge }); return ok({ challenge: challenge.toString('hex'), key });
    });
  }
  private async trust(): Promise<TrustStore> {
    const l = (await this.pool.query(`SELECT loaded_at FROM chip_trust_lists ORDER BY loaded_at DESC LIMIT 1`)).rows[0];
    return { age: l ? (this.clock().getTime() - new Date(iso(l.loaded_at)!).getTime()) / 86_400_000 : null, issuers: async (land) => (await this.pool.query(`SELECT der FROM chip_trust WHERE country = $1 LIMIT 60`, [land])).rows.map((r) => r.der as Buffer),
      cancelled: async (key, serial) => { const r = (await this.pool.query(`SELECT COALESCE(next_at, issued_at + interval '90 days') > now() AS current, EXISTS (SELECT 1 FROM chip_revoked x WHERE x.key_sha256 = l.key_sha256 AND x.serial = $2) AS revoked FROM chip_crl l WHERE l.key_sha256 = $1`, [key, serial])).rows[0]; return { revoked: r?.revoked === true, current: r?.current === true }; } };
  }
  /** The bytes from the chip. They are looked at once and never stored; the case keeps coded results. If the country's signature, the face and the name all agree, the case is confirmed at once; otherwise a reviewer decides. */
  async submitChip(userId: string, f: ChipFiles): Promise<Out<{ result: string }>> {
    if (!validIds(userId)) return fail('NOT_FOUND'); const m = this.chips.get(userId); if (!m?.challenge || Date.now() - m.at > CHIP_MINUTES * 60_000 || !this.fpKey) return fail('INVALID_STATE'); const challenge = m.challenge; m.challenge = null; // one answer for one number
    let missing = false; const store = await this.trust().catch((e): TrustStore => { if (!missingTable(e)) throw e; missing = true; return { age: null, issuers: async () => [], cancelled: async () => ({ revoked: false, current: false }) }; }), now = this.clock();
    const v = await verifyChip(f, challenge, store, now), z = chipZone(f.dg1, now); let result = !z ? 'chip_unreadable' : v.ok ? (sameState(z.country, v.country) ? 'genuine' : 'country_mismatch') : v.reason, face: string | null = null; if (missing) this.log.warn('chip.no_table');
    if (result === 'genuine' && this.vision.chip) { // a photo is opened only after the country's signature on it was confirmed
      const photo = chipPhoto(f.dg2), s = (await this.pool.query(`SELECT * FROM case_files WHERE case_id = $1 AND kind = 'selfie'`, [m.caseId])).rows[0] as Row | undefined; face = 'none'; if (photo && s) try { face = likeness(await this.vision.chip(photo, this.read(m.caseId, s))); } catch (e) { this.log.warn('chip.photo.failed', errFields(e)); }
    }
    return this.tx<{ result: string }>('checks.chip', async (c) => {
      const k = (await c.query(`SELECT * FROM review_cases WHERE id = $1 AND user_id = $2 FOR UPDATE`, [m.caseId, userId])).rows[0] as Row | undefined; if (!k || k.status !== 'under_review') return fail('INVALID_STATE');
      const rep = k.report as { lines?: string; adult?: boolean | null; dob?: string }, add: Record<string, unknown> = { chip: result };
      if (result === 'hash_mismatch' || result === 'signature_invalid' || result === 'country_mismatch' || result === 'certificate_revoked') await this.signal(c, userId, 'chip_changed');
      if (z && v.ok && result === 'genuine') {
        const read = rep.lines === 'read', same = read ? !!(await c.query(`SELECT 1 FROM document_prints WHERE fingerprint = $1 AND user_id = $2 AND created_at >= $3`, [this.printOf(z), userId, k.created_at])).rows[0] && (!rep.dob || rep.dob === this.dobCode(m.caseId, z.dob)) : null;
        Object.assign(add, { chipSame: same, chipFace: face, chipOriginal: v.original, chipCancelledChecked: v.cancelledChecked, chipCountry: v.country, chipExpired: outOfDate(z, now) });
        if (same !== false) { // the same passport as in the picture, or a page nobody could read: the chip's word counts
          const isAdult = adult(z, now); Object.assign(add, { adult: isAdult, dob: this.dobCode(m.caseId, z.dob) });
          if (!read) { const u = await c.query(`SELECT display_name FROM users WHERE id = $1`, [userId]); Object.assign(add, { usedElsewhere: await this.print(c, userId, this.printOf(z)), legalName: compareName(this.readName(k), z), profileName: compareName(asStr(u.rows[0]!.display_name), z), nameFits: nameFits(asStr(u.rows[0]!.display_name), z) }); }
          if (!isAdult) { await this.set(c, userId, 'age', 'under_review', { hold: true, event: 'sent_to_reviewer' }); }
        }
      }
      await c.query(`UPDATE review_cases SET report = report || $2::jsonb WHERE id = $1`, [m.caseId, JSON.stringify(add)]); if (result === 'genuine') { this.chips.delete(userId); await this.byItself(c, userId, m.caseId); } return ok({ result });
    });
  }
  async trustList(actorId: string): Promise<Out<TrustListView | null>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('chip.list', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      try {
        const u = (await this.pool.query(`SELECT tried_at, finished_at, result FROM chip_updates`)).rows[0], updating = !!u && u.finished_at === null && this.clock().getTime() - new Date(iso(u.tried_at)!).getTime() < 20 * 60_000, problem = !updating && u ? (u.finished_at === null ? 'interrupted' : optStr((u.result as { problem?: string }).problem)) : null;
        const l = (await this.pool.query(`SELECT * FROM chip_trust_lists ORDER BY loaded_at DESC LIMIT 1`)).rows[0]; if (!l) return ok({ updating, problem, loaded: null });
        const k = await this.pool.query(`SELECT t.country, count(*)::int AS n, (SELECT bool_or(COALESCE(x.next_at, x.issued_at + interval '90 days') > now()) FROM chip_crl x WHERE x.country = t.country) AS current FROM chip_trust t GROUP BY t.country ORDER BY t.country`);
        return ok({ updating, problem, loaded: { signedBy: asStr(l.signed_by), signer: asStr(l.signer_sha256), certificates: Number(l.certificates), at: iso(l.loaded_at)!, old: this.clock().getTime() - new Date(iso(l.loaded_at)!).getTime() > TRUST_LIST_DAYS * 86_400_000, countries: k.rows.map((r) => ({ code: asStr(r.country), certificates: Number(r.n), cancelled: r.current === true ? 'current' as const : r.current === false ? 'old' as const : 'none' as const })) } });
      } catch (e) { if (missingTable(e)) return ok(null); throw e; }
    });
  }
  /** Replaces the whole list. `actorId` null: the server fetched it from the official address itself. */
  private async saveList(l: MasterList, actorId: string | null): Promise<Out<{ signedBy: string; certificates: number }>> {
    return this.tx<{ signedBy: string; certificates: number }>('chip.list.load', async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['chip_trust']); await c.query('DELETE FROM chip_trust');
      const id = asStr((await c.query(`INSERT INTO chip_trust_lists (signed_by, signer_sha256, certificates, loaded_by) VALUES ($1,$2,$3,$4) RETURNING id`, [l.signedBy, l.signer, l.certs.length, actorId])).rows[0]!.id);
      await c.query(`INSERT INTO chip_trust (sha256, list_id, country, der, valid_until) SELECT s, $1::uuid, k, decode(d, 'base64'), u FROM unnest($2::text[], $3::text[], $4::text[], $5::timestamptz[]) AS x(s, k, d, u)`, [id, l.certs.map((x) => x.sha256), l.certs.map((x) => x.country), l.certs.map((x) => x.der.toString('base64')), l.certs.map((x) => x.until.toISOString())]);
      await trustAudit(c, 'chip_list_loaded', actorId, 'chip_list', id, { signedBy: l.signedBy, certificates: l.certs.length }); return ok({ signedBy: l.signedBy, certificates: l.certs.length });
    });
  }
  /** By hand, for the day the official address changes. An administrator is responsible for where the file came from. */
  async loadTrustList(actorId: string, file: Buffer): Promise<Out<{ signedBy: string; certificates: number }>> {
    if (!validIds(actorId)) return fail('NOT_FOUND'); if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND'); const l = masterList(file); return l ? this.saveList(l, actorId) : fail('INVALID_INPUT');
  }
  /** Saves one country's list of cancelled certificates. An older list never replaces a newer one. */
  private async saveCancelled(l: CancelledList): Promise<void> {
    await this.tx('chip.cancelled', async (c) => {
      const r = await c.query(`INSERT INTO chip_crl (key_sha256, country, issued_at, next_at) VALUES ($1,$2,$3,$4) ON CONFLICT (key_sha256) DO UPDATE SET issued_at = EXCLUDED.issued_at, next_at = EXCLUDED.next_at, loaded_at = now() WHERE chip_crl.issued_at <= EXCLUDED.issued_at RETURNING 1`, [l.key, l.country, l.issuedAt.toISOString(), l.nextAt?.toISOString() ?? null]); if (!r.rows[0]) return ok(null);
      await c.query('DELETE FROM chip_revoked WHERE key_sha256 = $1', [l.key]); await c.query(`INSERT INTO chip_revoked (key_sha256, serial) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`, [l.key, l.serials]); return ok(null);
    });
  }
  /** An administrator asks for the newest lists now. The work goes on after the answer. */
  async updateListsNow(actorId: string): Promise<Out<{ started: true }>> {
    if (!validIds(actorId)) return fail('NOT_FOUND'); if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
    if (!(await this.claimUpdate(5))) return fail('INVALID_STATE'); const w: Promise<void> = this.fetchLists(true).finally(() => this.working.delete(w)); this.working.add(w); return ok({ started: true as const });
  }
  /** From time to time: country certificates once a month, cancelled ones once a week. Called often, does something rarely. */
  async updateLists(): Promise<void> {
    try { if (await this.claimUpdate(7 * 24 * 60)) await this.fetchLists(false); } catch (e) { if (!missingTable(e)) this.log.error('chip.update.failed', errFields(e)); }
  }
  /** One update at a time, also with several servers. A failed or interrupted one is tried again after six hours. */
  private async claimUpdate(minutes: number): Promise<boolean> {
    const r = await this.pool.query(`INSERT INTO chip_updates (one) VALUES (true) ON CONFLICT (one) DO UPDATE SET tried_at = now(), finished_at = NULL, result = '{}'::jsonb WHERE chip_updates.tried_at < now() - make_interval(mins => CASE WHEN chip_updates.finished_at IS NULL OR chip_updates.result ? 'problem' THEN LEAST($1::int, 360) ELSE $1::int END) RETURNING 1`, [minutes]); return !!r.rows[0];
  }
  private async fetchLists(force: boolean): Promise<void> {
    const res: { problem?: string; lists: number; missed: number } = { lists: 0, missed: 0 }, now = this.clock();
    try {
      const last = (await this.pool.query(`SELECT max(loaded_at) AS at FROM chip_trust_lists WHERE EXISTS (SELECT 1 FROM chip_trust)`)).rows[0]?.at;
      if (force || !last || now.getTime() - new Date(iso(last)!).getTime() > 30 * 86_400_000) { let l: MasterList | null = null; try { l = masterList(await this.sources.list()); } catch (e) { this.log.warn('chip.list.fetch', errFields(e)); res.problem = 'list_unreachable'; } if (l?.signedBy === 'DE') await this.saveList(l, null); else res.problem ??= 'list_not_valid'; } // the old list stays when the new one is not right
      const t = await this.trust(), rows = (await this.pool.query(`SELECT der FROM chip_trust WHERE valid_until > now()`)).rows.map((r) => r.der as Buffer), urls = [...new Set(rows.flatMap(cancelledUrls))]; let i = 0;
      const one = async (): Promise<void> => { while (i < urls.length) { const u = urls[i++]!; try { const l = await cancelledList(await this.sources.cancelled(u), t.issuers); if (!l) throw new Error('not signed by a known country'); await this.saveCancelled(l); res.lists++; } catch { res.missed++; } } }; await Promise.all([one(), one(), one()]);
    } catch (e) { this.log.error('chip.update.failed', errFields(e)); res.problem = 'try_later'; }
    await this.pool.query(`UPDATE chip_updates SET finished_at = now(), result = $1::jsonb`, [JSON.stringify(res)]).catch(() => undefined); this.log.info('chip.updated', { lists: res.lists, missed: res.missed, problem: res.problem ?? null });
  }

  // ------------------------------------------------------------------ the owner's switches
  async setShown(userId: string, dim: Dimension, shown: boolean): Promise<Out<{ shown: boolean }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('checks.shown', async () => { const r = await this.pool.query(`UPDATE trust_checks SET shown = $3, updated_at = now() WHERE user_id = $1 AND dimension = $2 RETURNING shown`, [userId, dim, shown]); return r.rows[0] ? ok({ shown }) : fail('NOT_FOUND'); });
  }
  async remove(userId: string, dim: Dimension): Promise<Out<{ removed: true }>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.tx<{ removed: true }>('checks.remove', async (c) => { const r = await c.query(`SELECT status, age_hold FROM trust_checks WHERE user_id = $1 AND dimension = $2 FOR UPDATE`, [userId, dim]); if (r.rows[0]?.status !== 'verified' || r.rows[0].age_hold === true) return fail('INVALID_STATE');
      await this.set(c, userId, dim, 'revoked', { reason: 'removed_by_you', event: 'removed', actor: userId }); if (dim === 'photo') await c.query('DELETE FROM photo_prints WHERE user_id = $1', [userId]); return ok({ removed: true as const }); });
  }

  // ------------------------------------------------------------------ reviewers
  private item(r: Row, actorId: string): CaseItem { return { id: asStr(r.id), kind: asStr(r.kind) as 'photo' | 'document', displayName: asStr(r.display_name), username: optStr(r.username), docType: optStr(r.doc_type), country: optStr(r.issuing_country), wantsIdentity: r.wants_identity === true, submittedAt: iso(r.submitted_at)!, mine: r.reviewer_id === actorId, taken: r.reviewer_id !== null, escalated: r.escalated === true, appeal: r.appeal_note !== null }; }
  async queue(actorId: string): Promise<Out<{ cases: CaseItem[]; signals: Array<{ id: number; kind: string; n: number; displayName: string; username: string | null; at: string }>; approved: Array<{ userId: string; displayName: string; username: string | null; dimension: Dimension; at: string; /** Confirmed by software: a second look is worth it. */ auto: boolean }>; /** The reviewer's own case, which someone else has to decide. */ own: { waiting: number; otherReviewers: number } } | null>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('checks.queue', async () => {
      if (!(await hasRole(this.pool, actorId, 'identity_reviewer'))) return fail('NOT_FOUND');
      try {
        const admin = await hasRole(this.pool, actorId, 'admin'), k = await this.pool.query(`SELECT k.*, u.display_name, u.username FROM review_cases k JOIN users u ON u.id = k.user_id WHERE k.status = 'under_review' AND k.delete_images_at > now() AND k.user_id <> $1 AND (NOT k.escalated OR $2 OR k.reviewer_id = $1) ORDER BY k.submitted_at LIMIT 100`, [actorId, admin]);
        const s = await this.pool.query(`SELECT s.id, s.kind, s.n, s.last_at, u.display_name, u.username FROM integrity_signals s JOIN users u ON u.id = s.user_id WHERE s.seen_at IS NULL AND s.user_id <> $1 ORDER BY s.last_at DESC LIMIT 50`, [actorId]);
        const a = await this.pool.query(`SELECT t.user_id, t.dimension, t.verified_at, u.display_name, u.username, t.dimension = 'age' AND (SELECT r.report ? 'auto' FROM review_cases r WHERE r.user_id = t.user_id AND r.kind = 'document' AND r.status = 'approved' ORDER BY r.decided_at DESC LIMIT 1) IS TRUE AS auto FROM trust_checks t JOIN users u ON u.id = t.user_id WHERE t.status = 'verified' AND t.user_id <> $1 ORDER BY t.verified_at DESC LIMIT 20`, [actorId]);
        const own = (await this.pool.query(`SELECT (SELECT count(*)::int FROM review_cases WHERE user_id = $1 AND status = 'under_review' AND delete_images_at > now()) AS waiting, (SELECT count(DISTINCT s.user_id)::int FROM staff_roles s JOIN users u ON u.id = s.user_id WHERE s.role IN ('admin','identity_reviewer') AND s.user_id <> $1 AND u.account_status = 'active') AS others`, [actorId])).rows[0]!;
        return ok({ own: { waiting: Number(own.waiting), otherReviewers: Number(own.others) }, cases: k.rows.map((r) => this.item(r as Row, actorId)), signals: s.rows.map((r) => ({ id: Number(r.id), kind: asStr(r.kind), n: Number(r.n), displayName: asStr(r.display_name), username: optStr(r.username), at: iso(r.last_at)! })),
          approved: a.rows.map((r) => ({ userId: asStr(r.user_id), displayName: asStr(r.display_name), username: optStr(r.username), dimension: asStr(r.dimension) as Dimension, at: iso(r.verified_at)!, auto: r.auto === true })) });
      } catch (e) { if (missingTable(e)) return ok(null); throw e; }
    });
  }
  /** Role, not one's own case, and only a case that is waiting. Returns the locked row. */
  private async gate(c: PgQueryable, actorId: string, id: string): Promise<Out<Row>> {
    if (!(await hasRole(c, actorId, 'identity_reviewer'))) return fail('NOT_FOUND');
    const r = await c.query(`SELECT k.*, u.display_name, u.username FROM review_cases k JOIN users u ON u.id = k.user_id WHERE k.id = $1 FOR UPDATE OF k`, [id]), k = r.rows[0] as Row | undefined;
    if (!k) return fail('NOT_FOUND'); if (k.user_id === actorId) return fail('CONFLICT_OF_INTEREST'); if (k.status !== 'under_review' || new Date(iso(k.delete_images_at)!).getTime() <= this.clock().getTime()) return fail('INVALID_STATE');
    if (k.escalated === true && !(await hasRole(c, actorId, 'admin'))) return fail('FORBIDDEN');
    if (k.previous_reviewer_id === actorId) { const o = await c.query(`SELECT 1 FROM staff_roles WHERE role IN ('admin','identity_reviewer') AND user_id NOT IN ($1::uuid, $2::uuid) LIMIT 1`, [actorId, k.user_id]); if (o.rows[0]) return fail('CONFLICT_OF_INTEREST'); } // an appeal goes to someone else, when there is someone else
    return ok(k);
  }
  /** Taking a case is what opens its pictures, and every opening is written down. */
  async open(actorId: string, id: string): Promise<Out<CaseDetail>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.tx<CaseDetail>('checks.case.open', async (c) => {
      const g = await this.gate(c, actorId, id); if (!g.ok) return g; const k = g.value;
      if (k.reviewer_id !== null && k.reviewer_id !== actorId && !(await hasRole(c, actorId, 'admin'))) return fail('FORBIDDEN');
      if (k.reviewer_id !== actorId) { await c.query('UPDATE review_cases SET reviewer_id = $2 WHERE id = $1', [id, actorId]); k.reviewer_id = actorId; }
      const images: CaseDetail['images'] = {}, sources: CaseDetail['sources'] = {}; for (const f of (await c.query('SELECT * FROM case_files WHERE case_id = $1', [id])).rows as Row[]) { images[asStr(f.kind) as 'document'] = this.read(id, f).toString('base64'); if (f.kind === 'document' || f.kind === 'document_back') { const { sha256: _, ...facts } = f.facts as Record<string, unknown>; sources[f.kind] = { source: (f.source ?? null) as 'camera_capture' | null, receivedAt: iso(f.received_at), facts }; } }
      if (k.kind === 'photo' && k.photo_sha256) { const a = await c.query(`SELECT image FROM user_avatars WHERE user_id = $1`, [k.user_id]); if (a.rows[0]) images.profile = (a.rows[0].image as Buffer).toString('base64'); }
      const s = await c.query(`SELECT kind FROM integrity_signals WHERE user_id = $1 AND seen_at IS NULL`, [k.user_id]); await trustAudit(c, 'check_evidence_viewed', actorId, 'review_case', id);
      const o = k.kind !== 'document' ? [] : (await c.query(`SELECT u.id, u.display_name, u.username, wcim_suspended(u.id) AS blocked, bool_or(o.approved AND ${HOLDS}) AS confirmed FROM document_prints p JOIN document_prints o ON o.fingerprint = p.fingerprint AND o.user_id <> p.user_id JOIN users u ON u.id = o.user_id WHERE p.user_id = $1 AND p.created_at >= $2 GROUP BY u.id ORDER BY 5 DESC, u.id LIMIT 10`, [k.user_id, k.created_at])).rows as Row[], boss = o.length > 0 && await hasRole(c, actorId, 'admin');
      return ok({ ...this.item(k, actorId), profile: documentProfile(optStr(k.issuing_country) ?? '', optStr(k.doc_type) ?? ''), report: Object.fromEntries(Object.entries(k.report as Record<string, unknown>).filter(([x]) => x !== 'dob' && x !== 'dates')), legalName: this.readName(k), appealNote: optStr(k.appeal_note), memberNote: optStr(k.member_note), wantsPhoto: k.kind === 'photo' && k.photo_sha256 !== null, sources, images, signals: s.rows.map((r) => asStr(r.kind)), taken: o.some((r) => r.confirmed === true), others: boss ? o.map((r) => ({ userId: asStr(r.id), displayName: asStr(r.display_name), username: optStr(r.username), confirmed: r.confirmed === true, blocked: r.blocked === true })) : [], deleteAt: iso(k.delete_images_at)! });
    });
  }
  async escalate(actorId: string, id: string): Promise<Out<{ escalated: true }>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.tx<{ escalated: true }>('checks.case.escalate', async (c) => { const g = await this.gate(c, actorId, id); if (!g.ok) return g; if (g.value.reviewer_id !== actorId) return fail('FORBIDDEN'); await c.query('UPDATE review_cases SET escalated = true, reviewer_id = NULL WHERE id = $1', [id]); await trustAudit(c, 'check_escalated', actorId, 'review_case', id); return ok({ escalated: true as const }); });
  }
  async decide(actorId: string, id: string, d: CaseDecision): Promise<Out<{ status: string }>> {
    if (!validIds(actorId, id)) return fail('NOT_FOUND');
    return this.tx<{ status: string }>('checks.case.decide', async (c) => {
      const g = await this.gate(c, actorId, id); if (!g.ok) return g; const k = g.value, userId = asStr(k.user_id), admin = await hasRole(c, actorId, 'admin'), photo = k.kind === 'photo', before = k.status;
      if (k.reviewer_id !== actorId) return fail('FORBIDDEN'); // whoever decides has opened the pictures
      const close = async (status: 'approved' | 'rejected' | 'needs_action', reason: string | null) => { await c.query(`UPDATE review_cases SET status = $2, reason_code = $3, decided_at = now(), report = report - 'dob' - 'dates' WHERE id = $1`, [id, status, reason]); await trustAudit(c, `check_${status}`, actorId, 'review_case', id, { kind: asStr(k.kind), from: asStr(before), to: status, reason }); await notify(c, 'check_decided', userId, id); return ok({ status }); };
      const ended = async (code: string) => { // identity follows only when it was asked for, and never touches an identity confirmed in another way
        if (k.wants_identity !== true) return; const i = await c.query(`SELECT status FROM identity_checks WHERE user_id = $1 FOR UPDATE`, [userId]), from = i.rows[0] ? asStr(i.rows[0].status) : 'none'; if (from === 'verified') return;
        await c.query(`INSERT INTO identity_checks (user_id, status, reason_code, reviewer_id, decided_at) VALUES ($1,'rejected',$2,$3,now()) ON CONFLICT (user_id) DO UPDATE SET status = 'rejected', reason_code = EXCLUDED.reason_code, reviewer_id = EXCLUDED.reviewer_id, decided_at = now(), updated_at = now()`, [userId, code, actorId]); await verificationEvent(c, { userId, dimension: 'identity', event: 'reject', from, to: 'rejected', actorId, reason: code }); };
      if (d.decision !== 'approve') {
        const list: readonly string[] = d.decision === 'reject' ? REJECT_REASONS : AGAIN_REASONS; if (!list.includes(d.reasonCode) || (photo && d.reasonCode === 'under_18')) return fail('INVALID_INPUT'); const under = d.reasonCode === 'under_18', to = d.decision === 'reject' ? 'rejected' : 'needs_action';
        if (photo) for (const dim of ['live', 'photo'] as const) { if ((await this.statusOf(c, userId, dim)) === 'under_review') await this.set(c, userId, dim, to, { reason: d.reasonCode, event: d.decision === 'reject' ? 'reject' : 'need_info', actor: actorId }); }
        else { const a = await c.query(`SELECT status, age_hold FROM trust_checks WHERE user_id = $1 AND dimension = 'age'`, [userId]); if (a.rows[0]?.status !== 'verified' || under) await this.set(c, userId, 'age', to, { reason: d.reasonCode, hold: under ? true : d.decision === 'reject' && (k.report as { adult?: boolean | null }).adult !== false ? false : undefined, event: d.decision === 'reject' ? 'reject' : 'need_info', actor: actorId }); if (d.decision === 'reject') await ended(d.reasonCode); }
        return close(to, d.reasonCode);
      }
      if (photo) {
        const alive = d.confirmed.includes('live_person_seen'), match = d.confirmed.includes('selfie_matches_profile'), was = await this.statusOf(c, userId, 'live'); if ((!alive && was !== 'verified') || (was === 'verified' && !match) || (match && !k.photo_sha256)) return fail('INVALID_INPUT'); // a match needs a live person; without one there is nothing to approve
        if (match) { const a = await c.query(`SELECT encode(sha256(image), 'hex') AS sha FROM user_avatars WHERE user_id = $1 FOR UPDATE`, [userId]); if (a.rows[0]?.sha !== k.photo_sha256) return fail('INVALID_STATE'); }
        if (was === 'under_review') await this.set(c, userId, 'live', 'verified', { method: 'live_session_review', event: 'approve', actor: actorId });
        if ((await this.statusOf(c, userId, 'photo')) === 'under_review') await this.set(c, userId, 'photo', match ? 'verified' : 'needs_action', match ? { method: 'live_photo_review', sha: asStr(k.photo_sha256), event: 'approve', actor: actorId } : { reason: 'not_same_person', event: 'need_info', actor: actorId });
        return close('approved', null);
      }
      if (!this.fpKey) return fail('REVIEW_UNAVAILABLE'); // one document, one account could not be checked
      if (!['document_photo_reviewed', 'selfie_matches_document'].every((x) => d.confirmed.includes(x))) return fail('INVALID_INPUT');
      const years = ageOn(d.dateOfBirth ?? '', this.clock()), rep = k.report as { lines?: string; dates?: string[]; adult?: boolean | null; dob?: string; chip?: string; chipSame?: boolean | null }; if (years === null) return fail('INVALID_INPUT');
      if ((rep.chipSame === false || ['hash_mismatch', 'signature_invalid', 'country_mismatch', 'certificate_revoked'].includes(rep.chip ?? '')) && !admin) return fail('INVALID_STATE'); // the chip contradicts the page: an administrator has to settle that
      if (rep.dob && this.fpKey) { const [y, m, dd] = d.dateOfBirth!.split('-').map(Number) as [number, number, number]; if (this.dobCode(id, { y, m, d: dd }) !== rep.dob) return fail('DATES_DIFFER'); } // the page and the printed lines disagree: nobody picks the convenient one
      const profile = documentProfile(optStr(k.issuing_country) ?? '', optStr(k.doc_type) ?? ''); if (!profile) return fail('INVALID_STATE');
      if (rep.lines !== 'read' && rep.chip !== 'genuine') { // software could not read this document: what it would have checked is asked of the reviewer
        const number = (d.documentNumber ?? '').normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, ''), ends = d.expiryDate ? parseYmd(d.expiryDate) : null; if (!this.fpKey || number.length < 4 || number.length > 30 || (d.expiryDate ? !ends : !(d.noExpiry === true && profile.expiry === 'sometimes'))) return fail('INVALID_INPUT');
        if (ends && cmp(ends, utcToday(this.clock())) < 0) return fail('EXPIRED');
        const [y, m, dd] = d.dateOfBirth!.split('-').map(Number) as [number, number, number]; if (years >= MIN_ADULT_AGE && !(rep.dates ?? []).includes(this.dobCode(id, { y, m, d: dd })) && d.dateChecked !== true) return fail('CHECK_AGAIN'); // no second reading agrees: the reviewer looks at the date once more
        (k.report as { usedElsewhere?: boolean }).usedElsewhere = await this.print(c, userId, this.printCode(documentClass(profile.type), profile.country, number));
      }
      if (years < MIN_ADULT_AGE) { await this.set(c, userId, 'age', 'rejected', { reason: 'under_18', hold: true, event: 'reject', actor: actorId }); await ended('under_18'); return close('rejected', 'under_18'); }
      if (rep.adult === false && !admin) return fail('INVALID_STATE'); // the printed lines say otherwise: an administrator has to settle that
      const refused = await this.confirmAge(c, k, actorId); if (refused) return fail(refused);
      if (k.wants_identity === true && d.identity === true) {
        if (!d.confirmed.includes('name_matches_profile') || d.expectedName !== k.display_name) return fail('INVALID_STATE'); // the name changed, or was not compared
        await this.confirmIdentity(c, k, asStr(k.display_name), actorId);
      } else await ended('name_mismatch');
      return close('approved', null);
    }, fail('IDENTITY_TAKEN'));
  }
  async revoke(actorId: string, userId: string, dim: Dimension, reasonCode: 'new_evidence' | 'issued_in_error' | 'impersonation_confirmed'): Promise<Out<{ status: string }>> {
    if (!validIds(actorId, userId)) return fail('NOT_FOUND');
    return this.tx<{ status: string }>('checks.revoke', async (c) => { if (!(await hasRole(c, actorId, 'identity_reviewer'))) return fail('NOT_FOUND'); if (actorId === userId) return fail('CONFLICT_OF_INTEREST');
      const r = await c.query(`SELECT status FROM trust_checks WHERE user_id = $1 AND dimension = $2 FOR UPDATE`, [userId, dim]); if (r.rows[0]?.status !== 'verified') return fail('INVALID_STATE');
      await this.set(c, userId, dim, 'revoked', { reason: reasonCode, event: 'revoke', actor: actorId }); await trustAudit(c, 'check_revoked', actorId, 'user', userId, { dimension: dim, from: 'verified', to: 'revoked', reason: reasonCode }); await notify(c, 'check_decided', userId, `${dim}:${Date.now()}`); return ok({ status: 'revoked' }); });
  }
  async signalSeen(actorId: string, id: number): Promise<Out<{ seen: true }>> {
    if (!validIds(actorId)) return fail('NOT_FOUND');
    return this.guard('checks.signal', async () => { if (!(await hasRole(this.pool, actorId, 'identity_reviewer'))) return fail('NOT_FOUND'); const r = await this.pool.query(`UPDATE integrity_signals SET seen_at = now(), seen_by = $2 WHERE id = $1 AND seen_at IS NULL AND user_id <> $2 RETURNING 1`, [id, actorId]); return r.rows[0] ? ok({ seen: true as const }) : fail('NOT_FOUND'); });
  }

  // ------------------------------------------------------------------ gender: what a person says about themselves, nothing more
  async gender(userId: string): Promise<Out<{ value: string | null; selfText: string | null; shown: boolean } | null>> {
    if (!validIds(userId)) return fail('NOT_FOUND');
    return this.guard('gender.get', async () => { try { const r = (await this.pool.query('SELECT value, self_text, shown FROM profile_gender WHERE user_id = $1', [userId])).rows[0]; return ok({ value: optStr(r?.value), selfText: optStr(r?.self_text), shown: r?.shown === true }); } catch (e) { if (missingTable(e)) return ok(null); throw e; } });
  }
  async setGender(userId: string, g: { value: string | null; selfText?: string; shown: boolean }): Promise<Out<{ value: string | null; selfText: string | null; shown: boolean } | null>> {
    if (!validIds(userId)) return fail('NOT_FOUND'); const text = g.value === 'self_described' ? (g.selfText ?? '').replace(/\s+/g, ' ').trim() : null; if (g.value === 'self_described' && !text) return fail('INVALID_INPUT');
    const done = await this.guard('gender.set', async () => { if (g.value === null) await this.pool.query('DELETE FROM profile_gender WHERE user_id = $1', [userId]); else await this.pool.query(`INSERT INTO profile_gender (user_id, value, self_text, shown) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id) DO UPDATE SET value = EXCLUDED.value, self_text = EXCLUDED.self_text, shown = EXCLUDED.shown, updated_at = now()`, [userId, g.value, text, g.shown && g.value !== 'not_said']); return ok(null); });
    return done.ok ? this.gender(userId) : done;
  }

  /** Housekeeping, every few minutes: live pictures leave memory, overdue evidence leaves the database, old records go. */
  async maintain(): Promise<void> {
    const t = Date.now(); for (const [k, v] of this.frames) if (t - v.at > 10 * 60_000) this.frames.delete(k); for (const [k, v] of this.chips) if (t - v.at > CHIP_MINUTES * 60_000) this.chips.delete(k);
    try {
      const u = await this.pool.query(`SELECT DISTINCT user_id FROM (SELECT user_id FROM review_cases WHERE (status = 'capturing' AND created_at < now() - make_interval(mins => $1::int)) OR (status = 'processing' AND COALESCE(submitted_at, created_at) < now() - make_interval(mins => $2::int)) OR (status = 'under_review' AND delete_images_at <= now())
        UNION ALL SELECT user_id FROM live_sessions WHERE status IN ('open','processing') AND created_at < now() - make_interval(mins => $2::int) UNION ALL SELECT user_id FROM trust_checks WHERE dimension <> 'age' AND status = 'verified' AND expires_at <= now()) x LIMIT 200`, [CAPTURE_MINUTES, WORK_MINUTES]);
      for (const r of u.rows) await this.tx('checks.lapse', async (c) => { await this.lapse(c, asStr(r.user_id)); return ok(null); });
      await this.pool.query(`DELETE FROM live_sessions WHERE created_at < now() - interval '30 days' AND status NOT IN ('open','processing')`);
      await this.pool.query(`DELETE FROM review_cases WHERE decided_at < now() - interval '730 days'`); await this.pool.query(`DELETE FROM integrity_signals WHERE last_at < now() - interval '365 days'`);
    } catch (e) { if (!missingTable(e)) this.log.error('checks.maintain.failed', errFields(e)); }
  }
}

export interface PublicChecks { live: boolean; photo: boolean; age: boolean }
/** Shared by profiles and search. One extra read, and an older database simply shows nothing. */
export async function publicChecks(pool: PgQueryable, ids: string[]): Promise<Map<string, PublicChecks>> {
  const out = new Map<string, PublicChecks>(); if (!ids.length) return out;
  try {
    const { rows } = await pool.query(`SELECT t.user_id, t.dimension FROM trust_checks t LEFT JOIN user_avatars a ON a.user_id = t.user_id WHERE t.user_id = ANY($1::uuid[]) AND t.status = 'verified' AND t.shown AND (t.dimension = 'age' OR t.expires_at > now()) AND (t.dimension <> 'photo' OR t.photo_sha256 = encode(sha256(a.image), 'hex'))`, [ids]);
    for (const r of rows) { const k = asStr(r.user_id), v = out.get(k) ?? { live: false, photo: false, age: false }; v[asStr(r.dimension) as Dimension] = true; out.set(k, v); }
  } catch { /* no table, no indicators */ }
  return out;
}
