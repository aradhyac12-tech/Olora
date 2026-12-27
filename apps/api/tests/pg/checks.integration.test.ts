// Photo, age and document checks against the real API and PostgreSQL. The part that looks at pictures is replaced here, so that every rule around it can be attacked;
// what it really sees is tested with real pictures in vision.real.test.ts.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb, db, num, q, skip, world, type Member, type WorldOptions } from './trustHarness.ts';
import type { DocumentFacts, LiveAnswer, Vision } from '../../src/vision/client.ts';
import type { Prepared } from '../../src/vision/prepare.ts';
import { pictureKind } from '../../src/vision/kind.ts';
import { createHash } from 'node:crypto';
import type { FrameFacts, Step } from '../../src/trust/checks/decide.ts';
import { jpeg, segment } from '../jpegFixture.ts';
import { Country, list, passport, zipOf, type Made } from '../support/chipMaker.ts';
import { keyringOf } from '../../src/trust/sealed.ts';
import { PictureProofs } from '../../src/trust/checks/source.ts';
import { ChecksService } from '../../src/trust/checks/service.ts';
import { checkCoreSchema } from '../../src/server/coreSchema.ts';
import { checkDigit } from '../../src/trust/idv/passport.ts';
after(closeDb);

let seq = 0;
/** A different file every time, like a camera. */
const pic = (side = 480): string => { const b = jpeg({ side, scan: 1200 }); seq++; return Buffer.concat([b.subarray(0, 2), segment(0xdd, Buffer.from([seq >> 8, seq & 255])), b.subarray(2)]).toString('base64'); };
const good: FrameFacts = { faces: 1, yaw: 0, eyes: 80, light: 130, contrast: 40, sharp: 12, covered: null, glare: false, detail: 60, cut: false }, at = (s: Step): FrameFacts => ({ ...good, yaw: s === 'left' ? 0.25 : s === 'right' ? -0.25 : 0, eyes: s === 'closer' ? 120 : 80 });
class Eyes implements Vision {
  configured = true; steps: Step[] = []; same = 0.8; change: Partial<LiveAnswer> = {}; frames: ((f: FrameFacts[]) => FrameFacts[]) | null = null; doc: Partial<DocumentFacts> = {}; hash = 'a1b2c3d4e5f60718'; hold: Promise<void> | null = null; boom = false;
  async live(_f: Uint8Array[], other: Uint8Array | null): Promise<LiveAnswer> { if (this.hold) await this.hold; if (this.boom) throw new Error('secret text'); const f = this.steps.map(at); return { frames: this.frames ? this.frames(f) : f, profile: other ? good : null, toProfile: other ? this.same : null, toTurned: 0.7, toLast: 0.95, otherHash: other ? this.hash : null, ...this.change }; }
  chipLike: number | null = 0.8; async chip(): Promise<number | null> { return this.chipLike; }
  opened = 0; async prepare(f: Uint8Array, h: { turns: number; cut: object | null }): Promise<Prepared> { this.opened++; if (this.boom) throw new Error('secret text'); return { ok: true, jpeg: Buffer.from(pic(700 + h.turns), 'base64'), kind: pictureKind(f)!, from: { width: 4000, height: 3000 }, width: 700, height: 700, upright: true, smaller: true, program: Buffer.from(f).includes('Photoshop'), issues: ['blurry'] }; }
  async document(): Promise<DocumentFacts> { return { readable: true, text: zone({}), portrait: true, toSelfie: 0.6, ...this.doc }; }
}
function zone(z: { dob?: string; exp?: string; number?: string; name?: string; spoil?: boolean }): string {
  const n = (z.number ?? 'AC1234567').padEnd(9, '<'), d = z.dob ?? '900115', e = z.exp ?? '340101', x = '<'.repeat(14), D = (s: string) => s + checkDigit(s), body = `${D(n)}KGZ${D(d)}F${D(e)}${x}<`, comp = D(n) + D(d) + D(e) + x + '<';
  return `P<KGZ${(z.name ?? 'MEMBER<<ANN').padEnd(39, '<')}\n${body}${z.spoil ? (checkDigit(comp) + 1) % 10 : checkDigit(comp)}`;
}
const KEY = Buffer.alloc(32, 9);
async function start(o: WorldOptions = {}) { const eyes = new Eyes(); const w = await world({ policy: true, findable: true, vision: eyes, idv: { fingerprintKey: KEY, providers: {}, indiaAssessed: false }, ...o }); return { w, eyes, checks: w.trust.checks }; }
type W = Awaited<ReturnType<typeof start>>;
const photoOf = (m: Member, x: W, p = pic(200)) => x.w.expect(200, m, 'PUT', '/v1/profile/photo', { image: p });
const state = async (m: Member, x: W) => (await x.w.expect(200, m, 'GET', '/v1/checks')).checks;
/** Follows the movements the server asks for, one at a time. */
async function live(m: Member, x: W, purpose: 'photo' | 'document' = 'photo', wait = true) {
  let l = (await x.w.expect(201, m, 'POST', '/v1/checks/live', { purpose, consent: true })).live; const id = l.id, steps: Step[] = [];
  while (l.status === 'open') { steps.push(l.step); x.eyes.steps = steps; l = (await x.w.expect(200, m, 'POST', `/v1/checks/live/${id}/frame`, { n: l.n, image: pic() })).live; }
  if (wait) await x.checks.settled(); return { id, steps };
}
const send = (m: Member, x: W, more: object = {}) => x.w.expect(201, m, 'POST', '/v1/checks/document', { docType: 'passport', country: 'KG', front: pic(700), consent: true, ...more });
/** One clearer picture, as asked. */
const again = async (m: Member, x: W, more: object = { front: pic(700) }) => { await x.w.expect(200, m, 'POST', '/v1/checks/document/again', more); await x.checks.settled(); };
const caseOf = async (r: Member, x: W) => (await x.w.expect(200, r, 'GET', '/v1/review/checks')).review.cases;
const yes = ['document_photo_reviewed', 'selfie_matches_document'];

test('photo: a live match confirms this photo only; a new photo ends it at once, the same photo saved again does not', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Bob Viewer');
  assert.equal((await state(a, x)).photo.status, 'not_started'); 
  const mine = pic(200); await photoOf(a, x, mine); const s = await live(a, x);
  assert.equal(s.steps.length, 5); assert.equal(s.steps[0], 'straight'); assert.equal(s.steps[4], 'straight');
  const v = (await state(a, x)).photo; assert.equal(v.status, 'verified'); assert.ok(v.expiresAt); assert.equal((await state(a, x)).live.status, 'verified'); assert.ok((await x.w.call(a, 'POST', '/v1/checks/live', { purpose: 'photo', consent: true })).status >= 400, 'nothing left to confirm');
  const card = async () => (await x.w.expect(200, b, 'POST', '/v1/discovery/profile', { username: a.username })).profile.evidence.map((e: { kind: string }) => e.kind);
  assert.ok((await card()).includes('photo')); assert.ok(!(await card()).includes('identity'), 'a photo never says who someone is');
  await photoOf(a, x, mine); assert.equal((await state(a, x)).photo.status, 'verified', 'the same picture saved again');
  await x.w.expect(200, a, 'PUT', '/v1/checks/shown', { dimension: 'photo', shown: false }); assert.ok(!(await card()).includes('photo')); await x.w.expect(200, a, 'PUT', '/v1/checks/shown', { dimension: 'photo', shown: true });
  await photoOf(a, x); const n = (await state(a, x)).photo; assert.equal(n.status, 'expired'); assert.equal(n.reason, 'photo_changed'); assert.ok(!(await card()).includes('photo')); assert.ok((await card()).includes('live'), 'the live result stays'); assert.equal((await state(a, x)).live.status, 'verified');
  assert.equal(await num(`SELECT count(*)::int AS n FROM integrity_signals WHERE kind = 'photo_changed_after_check'`), 1);
  await live(a, x); assert.equal((await state(a, x)).photo.status, 'verified'); await x.w.expect(200, a, 'DELETE', '/v1/profile/photo'); assert.equal((await state(a, x)).photo.status, 'expired'); assert.equal((await state(a, x)).live.status, 'verified');
});

test('photo: another person, doubt, several faces, no face, darkness, missed movements and a changed face never confirm; nothing is ever rejected by software', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'); await photoOf(a, x);
  const f = (g: (v: FrameFacts, i: number) => FrameFacts) => () => { x.eyes.frames = (l) => l.map(g); };
  const noLive: Array<[string, () => void]> = [['several_faces', f((v, i) => (i === 2 ? { ...v, faces: 2 } : v))], ['no_face', f((v, i) => (i === 0 ? { ...v, faces: 0 } : v))], ['picture_black', f((v, i) => (i === 0 ? { ...v, faces: 0, light: 0 } : v))], ['too_dark', f((v) => ({ ...v, light: 20 }))], ['movement_missed', f((v) => ({ ...v, yaw: v.yaw * 0.1, eyes: 80 }))], ['eyes_covered', f((v) => ({ ...v, covered: 'eyes' }))], ['mouth_covered', f((v) => ({ ...v, covered: 'mouth' }))], ['face_changed', () => { x.eyes.change = { toLast: 0.1 }; }]];
  for (const [code, set] of noLive) { x.eyes.frames = null; x.eyes.change = {}; set(); await live(a, x); const s = await state(a, x); for (const d of ['live', 'photo']) { assert.equal(s[d].status, 'needs_action', code); assert.equal(s[d].reason, code); } }
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_checks WHERE status IN ('verified','rejected')`), 0); assert.equal(await num(`SELECT count(*)::int AS n FROM integrity_signals WHERE kind = 'repeated_failures'`), 1);
});

test('two results: a live person is confirmed while a photo that cannot be compared, or shows someone else, is not; the photo may stay and nobody is refused', { skip }, async () => {
  const x = await start(), b = await x.w.member('Bob Viewer'), p = (more: Partial<FrameFacts>, like: number | null = 0.9): Partial<LiveAnswer> => ({ profile: { ...good, ...more }, toProfile: like });
  const cases: Array<[string, Partial<LiveAnswer>, boolean]> = [['not_same_person', p({}, 0.2), false], ['not_sure', p({}, 0.45), true], ['glasses_glare', p({ glare: true }, 0.3), true], ['profile_no_face', p({ faces: 0 }, null), false], ['profile_several_faces', p({ faces: 2 }), false], ['profile_covered', p({ covered: 'eyes' }), false], ['profile_covered', p({ covered: 'mouth' }), false], ['profile_side', p({ yaw: 0.5 }), false], ['profile_cut', p({ cut: true }), false], ['profile_small', p({ detail: 12 }), false], ['profile_dark', p({ light: 20 }), false], ['profile_smooth', p({ sharp: 1.5 }), false]];
  for (const [code, change, ask] of cases) { const m = await x.w.member('Ann Member'); await photoOf(m, x); x.eyes.change = change; await live(m, x); const s = await state(m, x); assert.equal(s.live.status, 'verified', code); assert.equal(s.photo.status, 'needs_action', code); assert.equal(s.photo.reason, code); assert.equal(s.photo.canAskReview, ask, code);
    const kinds = (await x.w.expect(200, b, 'POST', '/v1/discovery/profile', { username: m.username })).profile.evidence.map((e: { kind: string }) => e.kind); assert.ok(kinds.includes('live') && !kinds.includes('photo'), code); assert.equal(s.photo.hasPhoto, true); }
  // reflections or clear glasses do not matter when the faces match anyway
  const g = await x.w.member('Ann Member'); await photoOf(g, x); x.eyes.change = p({ glare: true }, 0.7); await live(g, x); assert.equal((await state(g, x)).photo.status, 'verified');
  // failed, then a good second try
  const r = await x.w.member('Ann Member'); await photoOf(r, x); x.eyes.change = p({}, 0.45); await live(r, x); assert.equal((await state(r, x)).photo.status, 'needs_action'); x.eyes.change = {}; await live(r, x); assert.equal((await state(r, x)).photo.status, 'verified');
  // a later failed attempt does not take the live result away
  await photoOf(r, x); x.eyes.frames = (l) => l.map((v) => ({ ...v, light: 10 })); await live(r, x); assert.equal((await state(r, x)).live.status, 'verified'); assert.equal((await state(r, x)).photo.reason, 'too_dark');
});

test('without a profile photo: the account works, a live person can be confirmed, nothing suspicious is noted, no picture appears, and a match never does', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Bob Viewer'); await live(a, x); const s = await state(a, x); assert.equal(s.live.status, 'verified'); assert.equal(s.photo.status, 'not_started'); assert.equal(s.photo.hasPhoto, false);
  assert.equal(await num('SELECT count(*)::int AS n FROM user_avatars'), 0); assert.equal(await num('SELECT count(*)::int AS n FROM integrity_signals'), 0); assert.ok(!(await x.w.expect(200, b, 'POST', '/v1/discovery/profile', { username: a.username })).profile.evidence.some((e: { kind: string }) => e.kind === 'photo'));
  await assert.rejects(q(`INSERT INTO trust_checks (user_id, dimension, status, method, verified_at, expires_at) VALUES ($1,'photo','verified','live_photo', now(), now() + interval '1 day')`, [a.id]));
  await photoOf(a, x); await live(a, x); assert.equal((await state(a, x)).photo.status, 'verified', 'a photo added later is compared by itself'); await send(a, x); await live(a, x, 'document'); assert.equal((await state(a, x)).age.status, 'under_review', 'age does not depend on the photo');
});

test('a person who cannot do the movements asks a reviewer, who sees three pictures and the note, and decides both results separately', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), c = await x.w.member('Cy NoPhoto'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'); await photoOf(a, x); x.eyes.frames = (l) => l.map((v) => ({ ...v, yaw: 0, eyes: 80 }));
  await live(a, x); assert.equal((await state(a, x)).photo.canAskReview, true, 'after the first try'); await x.w.expect(201, a, 'POST', '/v1/checks/photo/review', { consent: true, note: 'I cannot turn my head.' }); assert.ok((await x.w.call(a, 'POST', '/v1/checks/photo/review', { consent: true })).status >= 400);
  let [k] = await caseOf(rev, x); const d = (await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {})).case; assert.equal(d.memberNote, 'I cannot turn my head.'); assert.equal(d.wantsPhoto, true); assert.deepEqual(Object.keys(d.images).sort(), ['profile', 'selfie', 'selfie_2', 'selfie_3']);
  assert.ok((await x.w.call(rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: ['selfie_matches_profile'] })).status >= 400, 'a match without a live person is nothing');
  await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: ['live_person_seen'] }); let s = await state(a, x); assert.equal(s.live.status, 'verified'); assert.equal(s.photo.status, 'needs_action'); assert.equal((await q('SELECT member_note FROM review_cases'))[0]!.member_note, null, 'the note goes too');
  await live(c, x); await x.w.expect(201, c, 'POST', '/v1/checks/photo/review', { consent: true }); [k] = await caseOf(rev, x); const e = (await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {})).case; assert.equal(e.wantsPhoto, false); assert.ok(!e.images.profile);
  assert.ok((await x.w.call(rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: ['live_person_seen', 'selfie_matches_profile'] })).status >= 400, 'no photo, no match'); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: ['live_person_seen'] }); s = await state(c, x); assert.equal(s.live.status, 'verified'); assert.equal(s.photo.status, 'not_started'); assert.equal(await num('SELECT count(*)::int AS n FROM case_files'), 0);
  // a new photo while waiting: the case ends and its pictures go
  const m = await x.w.member('Ann Member'); await photoOf(m, x); await live(m, x); await x.w.expect(201, m, 'POST', '/v1/checks/photo/review', { consent: true }); await photoOf(m, x); s = await state(m, x); assert.equal(s.live.status, 'needs_action'); assert.equal(s.photo.status, 'expired'); assert.equal(await num('SELECT count(*)::int AS n FROM case_files'), 0);
});

test('live pictures: secret order, one answer each, own session, no old files, no second session, time limits, and a daily limit', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Bob Other'); await photoOf(a, x); await photoOf(b, x);
  await x.w.expect(400, a, 'POST', '/v1/checks/live', { purpose: 'photo' }); // no consent, no camera
  const r = await x.w.call(a, 'POST', '/v1/checks/live', { purpose: 'photo', consent: true }), l = r.json.live; assert.deepEqual(Object.keys(l).sort(), ['expiresAt', 'id', 'n', 'of', 'status', 'step']); assert.ok(!r.text.includes('steps'), 'the order is not told');
  const url = `/v1/checks/live/${l.id}/frame`, first = pic();
  assert.equal((await x.w.call(b, 'POST', url, { n: 1, image: pic() })).status, 404, 'someone else’s session'); assert.equal((await x.w.call(null, 'POST', url, { n: 1, image: pic() })).status, 401);
  for (const bad of [{ n: 2, image: pic() }, { n: 1, image: Buffer.alloc(2000, 7).toString('base64') }, { n: 1, image: pic(100) }, { n: 1, image: 'x' }, { n: 1, image: pic(), status: 'verified' }]) assert.ok((await x.w.call(a, 'POST', url, bad)).status >= 400);
  const both = await Promise.all([x.w.call(a, 'POST', url, { n: 1, image: first }), x.w.call(a, 'POST', url, { n: 1, image: pic() }), x.w.call(a, 'POST', url, { n: 1, image: pic() })]); assert.equal(both.filter((y) => y.status === 200).length, 1, 'a movement is answered once, also at the same moment');
  // the same file again: in this session, in a later one, or on another account
  const used = both[0]!.status === 200 ? first : null; if (used) { const z = await x.w.expect(200, a, 'POST', url, { n: 2, image: used }); assert.equal(z.live.step, null); assert.equal((await state(a, x)).photo.reason, 'picture_reused'); const lb = (await x.w.expect(201, b, 'POST', '/v1/checks/live', { purpose: 'photo', consent: true })).live; await x.w.expect(200, b, 'POST', `/v1/checks/live/${lb.id}/frame`, { n: 1, image: used }); assert.equal((await state(b, x)).photo.reason, 'picture_reused'); }
  // starting twice at once leaves one open; the older one stops answering
  const [s1, s2] = await Promise.all([1, 2].map(() => x.w.call(a, 'POST', '/v1/checks/live', { purpose: 'photo', consent: true }))); assert.equal(await num(`SELECT count(*)::int AS n FROM live_sessions WHERE user_id = $1 AND status = 'open'`, [a.id]), 1); assert.ok(s1!.status === 201 || s2!.status === 201);
  const open = (await q(`SELECT id FROM live_sessions WHERE user_id = $1 AND status = 'open'`, [a.id]))[0]!.id; await q(`UPDATE live_sessions SET step_deadline = now() - interval '1 second' WHERE id = $1`, [open]); assert.notEqual((await x.w.call(a, 'POST', `/v1/checks/live/${open}/frame`, { n: 1, image: pic() })).status, 200, 'too late');
  assert.equal((await q(`SELECT status, result_code FROM live_sessions WHERE id = $1`, [open]))[0]!.result_code, 'too_slow');
  let limited = false; for (let i = 0; i < 14 && !limited; i++) limited = (await x.w.call(a, 'POST', '/v1/checks/live', { purpose: 'photo', consent: true })).status === 429; assert.ok(limited);
});

test('photo: swapped while being looked at, a restart in the middle, a crash and an unusual camera never confirm; asking for a person does', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'); await photoOf(a, x);
  let go!: () => void; x.eyes.hold = new Promise((r) => { go = r; }); await live(a, x, 'photo', false); assert.equal((await state(a, x)).photo.status, 'processing'); await photoOf(a, x); go(); await x.checks.settled(); x.eyes.hold = null; assert.notEqual((await state(a, x)).photo.status, 'verified'); assert.equal((await state(a, x)).photo.reason, 'photo_changed');
  x.eyes.boom = true; await live(a, x); x.eyes.boom = false; assert.equal((await state(a, x)).photo.reason, 'try_later');
  let l = (await x.w.expect(201, a, 'POST', '/v1/checks/live', { purpose: 'photo', consent: true })).live; const id = l.id; x.eyes.steps = []; while (l.status === 'open') { x.eyes.steps.push(l.step); l = (await x.w.expect(200, a, 'POST', `/v1/checks/live/${id}/frame`, { n: l.n, image: pic(), virtualCamera: true })).live; } await x.checks.settled();
  const p = (await state(a, x)).photo; assert.equal(p.status, 'needs_action'); assert.equal(p.reason, 'needs_a_person'); assert.equal(p.canAskReview, true);
  await x.w.expect(201, a, 'POST', '/v1/checks/photo/review', { consent: true }); assert.equal((await state(a, x)).photo.status, 'under_review'); assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE event_type = 'check_waiting'`), 1);
  const [k] = await caseOf(rev, x); const d = (await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {})).case; assert.ok(d.images.selfie && d.images.profile && !d.images.document);
  await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: ['live_person_seen', 'selfie_matches_profile'] }); assert.equal((await state(a, x)).photo.status, 'verified'); assert.equal(await num(`SELECT count(*)::int AS n FROM case_files`), 0, 'pictures go with the decision');
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE event_type = 'check_decided' AND recipient_user_id = $1`, [a.id]), 1);
  await x.w.expect(200, rev, 'POST', `/v1/review/members/${a.id}/revoke-check`, { dimension: 'photo', reasonCode: 'issued_in_error' }); assert.equal((await state(a, x)).photo.status, 'revoked');
});

test('document: only a reviewer confirms age and identity; pictures and the typed name are sealed, seen by the reviewer alone, and gone with the decision', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Bob Viewer'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), mod = await x.w.staff('Mo Moderator', 'moderator'), front = pic(700);
  assert.ok((await x.w.call(a, 'POST', '/v1/checks/live', { purpose: 'document', consent: true })).status >= 400, 'no document yet'); await send(a, x, { front, legalName: 'Member Ann' }); await live(a, x, 'document');
  let s = await state(a, x); assert.equal(s.age.status, 'under_review'); assert.equal(s.identity.status, 'under_review'); assert.equal(s.age.verifiedAt, null);
  const file = (await q(`SELECT blob, encode(blob, 'base64') AS t FROM case_files WHERE kind = 'document'`))[0]!; assert.ok(!(file.blob as Buffer).includes(Buffer.from(front, 'base64').subarray(100, 160)), 'encrypted'); const row = (await q(`SELECT report::text AS r, sealed_name FROM review_cases`))[0]!; const rep = JSON.parse(String(row.r)); assert.match(rep.dob, /^[0-9a-f]{64}$/, 'the birth date only as a keyed code'); delete rep.dob; /* random: now and then it contains 1990 */ assert.ok(!/1990|900115|AC1234567|MEMBER/i.test(JSON.stringify(rep)), 'no personal data in the report'); assert.ok(!(row.sealed_name as Buffer).toString('utf8').includes('Ann'));
  const [k] = await caseOf(rev, x); assert.equal(k.wantsIdentity, true);
  for (const who of [a, b, mod]) { assert.equal((await x.w.call(who, 'GET', '/v1/review/checks')).status, 404); assert.equal((await x.w.call(who, 'POST', `/v1/review/checks/${k.id}/open`, {})).status, 404); assert.equal((await x.w.call(who, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' })).status, 404); }
  assert.equal((await x.w.call(rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' })).status >= 400, true, 'not without looking');
  const o = await x.w.call(rev, 'POST', `/v1/review/checks/${k.id}/open`, {}), d = o.json.case; assert.match(String(o.headers['cache-control']), /no-store/); assert.equal(d.images.document, front); assert.equal(d.legalName, 'Member Ann'); assert.deepEqual([d.report.lines, d.report.adult, d.report.legalName, d.report.profileName, d.report.portrait, d.report.usedElsewhere], ['read', true, 'exact', 'exact', 'yes', false]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'check_evidence_viewed' AND actor_id = $1`, [rev.id]), 1);
  const dec = `/v1/review/checks/${k.id}/decision`; assert.ok((await x.w.call(rev, 'POST', dec, { decision: 'approve', confirmed: ['document_photo_reviewed'], dateOfBirth: '1990-01-15' })).status >= 400); assert.ok((await x.w.call(rev, 'POST', dec, { decision: 'approve', confirmed: yes })).status >= 400);
  const two = await Promise.all([1, 2].map(() => x.w.call(rev, 'POST', dec, { decision: 'approve', confirmed: [...yes, 'name_matches_profile'], dateOfBirth: '1990-01-15', identity: true, expectedName: 'Ann Member' }))); assert.deepEqual(two.map((r) => r.status === 200).sort(), [false, true]);
  s = await state(a, x); assert.equal(s.age.status, 'verified'); assert.equal(s.identity.status, 'verified'); assert.equal(await num(`SELECT count(*)::int AS n FROM case_files`), 0); assert.equal((await q(`SELECT sealed_name FROM review_cases`))[0]!.sealed_name, null);
  assert.equal((await q(`SELECT method FROM identity_checks`))[0]!.method, 'document_photo_review'); await q(`UPDATE users SET show_identity_check = true WHERE id = $1`, [a.id]);
  const pub = await x.w.call(b, 'POST', '/v1/discovery/profile', { username: a.username }); assert.ok(pub.text.includes('Age checked') && pub.text.includes('Identity checked')); assert.ok(!/1990|AC1234567|birthDate/i.test(pub.text));
  const dump = JSON.stringify([await q('SELECT * FROM trust_checks'), await q('SELECT * FROM review_cases'), await q('SELECT * FROM verification_events'), await q('SELECT * FROM trust_audit_events'), await q('SELECT * FROM live_sessions'), await q('SELECT * FROM document_prints')]); assert.ok(!/AC1234567|1990-01-15|900115/.test(dump), 'nothing from the document is kept');
  await assert.rejects(q(`UPDATE verification_events SET to_status = 'x' WHERE dimension = 'age'`)); // history cannot be rewritten
  await assert.rejects(q(`UPDATE review_cases SET status = 'under_review'`));
});

test('document: under 18 closes everything that involves other members at once, on every route, until a person says otherwise', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Bob Viewer'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'); x.eyes.doc = { text: zone({ dob: '120301' }) };
  assert.ok((await x.w.call(b, 'POST', '/v1/discovery/profile', { username: a.username })).status === 200); await send(a, x); await live(a, x, 'document');
  assert.equal((await state(a, x)).age.hold, true); assert.equal((await x.w.call(b, 'POST', '/v1/discovery/profile', { username: a.username })).status, 404, 'not visible to others');
  for (const [m, u, body] of [['POST', '/v1/discovery/search', { q: 'Bob' }], ['GET', '/v1/connections', undefined], ['POST', '/v1/connections/request', { username: b.username }], ['POST', '/v1/introductions', {}], ['POST', '/v1/invites', {}], ['GET', '/v1/finding/nearby', undefined], ['POST', '/v1/discovery/profile', { username: b.username }]] as const) { const r = await x.w.call(a, m, u, body); assert.equal(r.status, 403, `${m} ${u} ${r.status}`); assert.equal(r.json.error.code, 'ACCOUNT_RESTRICTED'); }
  assert.deepEqual((await x.w.expect(200, a, 'GET', '/v1/trust')).trust.access.restricted, ['age_hold']);
  const [k] = await caseOf(rev, x); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {});
  assert.ok((await x.w.call(rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' })).status >= 400, 'a reviewer cannot overrule the printed lines alone');
  await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: yes, dateOfBirth: '2012-03-01' }); let s = await state(a, x); assert.equal(s.age.status, 'rejected'); assert.equal(s.age.reason, 'under_18'); assert.equal(s.age.hold, true); assert.equal(s.document.canAppeal, true);
  // changing the account's own statements does not help; an appeal with an adult document, decided by someone else, does
  x.eyes.doc = {}; assert.equal((await x.w.call(a, 'POST', '/v1/checks/document', { docType: 'passport', country: 'KG', front: pic(700), consent: true })).json.error.code, 'COOLDOWN'); await send(a, x, { appeal: 'The earlier document was my sister’s.' }); await live(a, x, 'document'); assert.equal((await state(a, x)).age.hold, true, 'still closed while waiting');
  const [k2] = await caseOf(rev, x); assert.equal(k2.appeal, true); const other = await x.w.staff('Olga Other', 'admin'); assert.ok((await x.w.call(rev, 'POST', `/v1/review/checks/${k2.id}/open`, {})).status >= 400, 'not the same reviewer'); await x.w.expect(200, other, 'POST', `/v1/review/checks/${k2.id}/open`, {});
  await x.w.expect(200, other, 'POST', `/v1/review/checks/${k2.id}/decision`, { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' }); s = await state(a, x); assert.equal(s.age.status, 'verified'); assert.equal(s.age.hold, false); await x.w.expect(200, a, 'GET', '/v1/connections');
});

test('document: 18 today is adult, tomorrow is not; expired, unreadable, unread, altered lines, wrong face and other spellings each get their own honest result', { skip }, async () => {
  const x = await start(), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), now = new Date(), ymd = (add: number) => { const d = new Date(Date.UTC(now.getUTCFullYear() - 18, now.getUTCMonth(), now.getUTCDate() + add)); return `${String(d.getUTCFullYear() % 100).padStart(2, '0')}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`; };
  let n = 0; const run = async (doc: Partial<DocumentFacts>, name = 'Ann Member') => { const m = await x.w.member('Ann Member'); x.eyes.doc = doc; await send(m, x, { legalName: name }); await live(m, x, 'document'); for (let i = 0; i < 2 && (await state(m, x)).document?.status === 'capturing'; i++) await again(m, x); n++; const s = await state(m, x), k = (await caseOf(rev, x)).find((c: { username: string }) => c.username === m.username), report = k ? (await q('SELECT report FROM review_cases WHERE id = $1', [k.id]))[0]!.report as Record<string, unknown> : null; return { s, report }; };
  const num9 = () => `AD${1000000 + n}`; let r = await run({ text: zone({ dob: ymd(0), number: num9() }) }); assert.equal(r.report!.adult, true); r = await run({ text: zone({ dob: ymd(1), number: num9() }) }); assert.equal(r.report!.adult, false); assert.equal(r.s.age.hold, true);
  r = await run({ text: zone({ exp: '200101', number: num9() }) }); assert.equal(r.s.age.reason, 'document_expired'); assert.equal(r.report, null); r = await run({ readable: false, text: '' }); assert.equal(r.s.age.reason, 'document_unreadable');
  r = await run({ text: zone({ spoil: true, number: num9() }) }); assert.equal(r.report!.lines, 'unclear'); assert.equal(r.report!.adult, null, 'a wrong check digit gives no age'); r = await run({ text: 'HELLO' }); assert.equal(r.report!.lines, 'none');
  r = await run({ toSelfie: 0.1, text: zone({ number: num9() }) }); assert.equal(r.report!.portrait, 'no'); r = await run({ portrait: false, toSelfie: null, text: zone({ number: num9() }) }); assert.equal(r.report!.portrait, 'none');
  r = await run({ text: zone({ number: num9() }) }, 'Анн Member'); assert.equal(r.report!.legalName, 'exact'); r = await run({ text: zone({ number: num9(), name: 'SMITH<<JOHN' }) }); assert.equal(r.report!.legalName, 'mismatch');
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_checks WHERE dimension = 'age' AND status IN ('verified','rejected')`), 0, 'software decided nothing');
});

test('document: one document cannot confirm two accounts, and nobody is told about the other one; reviewers cannot decide their own case', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Ann Member'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), dec = { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' };
  await send(a, x); await live(a, x, 'document'); let [k] = await caseOf(rev, x); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {}); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, dec);
  await send(b, x); await live(b, x, 'document'); [k] = await caseOf(rev, x); const o = await x.w.call(rev, 'POST', `/v1/review/checks/${k.id}/open`, {}); assert.equal(o.json.case.report.usedElsewhere, true); assert.ok(!o.text.includes(a.username)); assert.ok(o.json.case.signals.includes('document_on_other_account'));
  assert.ok((await x.w.call(rev, 'POST', `/v1/review/checks/${k.id}/decision`, dec)).status >= 400); const own = await x.w.call(b, 'GET', '/v1/checks'); assert.ok(!/elsewhere|other_account|duplicate/i.test(own.text)); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'reject', reasonCode: 'suspected_fraud' }); assert.equal((await state(b, x)).age.status, 'rejected'); assert.equal((await state(b, x)).age.hold, false);
  x.eyes.doc = { text: zone({ number: 'ZZ7654321' }) }; await send(rev, x); await live(rev, x, 'document'); const mine = (await q(`SELECT id FROM review_cases WHERE user_id = $1`, [rev.id]))[0]!.id; assert.equal((await caseOf(rev, x)).length, 0); assert.equal((await x.w.call(rev, 'POST', `/v1/review/checks/${mine}/open`, {})).json.error.code, 'CONFLICT_OF_INTEREST');
});

test('same photo on two accounts is noted for a person, never told to either, and blocks nobody', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Bob Copy'), c = await x.w.member('Cy Near'), p = pic(200); await photoOf(a, x, p); await live(a, x); await photoOf(b, x, p); await live(b, x); x.eyes.hash = 'a1b2c3d4e5f60719'; await photoOf(c, x); await live(c, x);
  assert.deepEqual((await q(`SELECT kind FROM integrity_signals ORDER BY id`)).map((r) => r.kind), ['same_photo_file', 'similar_photo']); assert.equal((await state(b, x)).photo.status, 'verified');
  for (const m of [a, b]) assert.ok(!/same_photo|similar/i.test((await x.w.call(m, 'GET', '/v1/checks')).text)); const rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), s = (await x.w.expect(200, rev, 'GET', '/v1/review/checks')).review.signals; assert.equal(s.length, 2); await x.w.expect(200, rev, 'POST', '/v1/review/signals/seen', { id: s[0].id }); assert.equal((await x.w.call(a, 'POST', '/v1/review/signals/seen', { id: s[1].id })).status, 404);
});

test('time limits, deletion, export and gender', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'); await photoOf(a, x); await live(a, x); await send(a, x, { legalName: 'Ann Member' }); await live(a, x, 'document');
  await q(`UPDATE review_cases SET delete_images_at = now() - interval '1 second'`); assert.equal((await caseOf(rev, x)).length, 0); await x.checks.maintain(); assert.equal(await num(`SELECT count(*)::int AS n FROM case_files`), 0); assert.equal((await state(a, x)).age.reason, 'not_reviewed_in_time');
  await q(`UPDATE trust_checks SET expires_at = now() - interval '1 second' WHERE dimension = 'photo'`); assert.equal((await state(a, x)).photo.status, 'expired');
  const e = await x.w.call(a, 'GET', '/v1/account/export'); assert.ok(e.json.photoAndAgeChecks.length === 3 && e.json.reviewCases.length === 1); assert.ok(!/blob|fingerprint|frame_hashes/.test(e.text));
  assert.deepEqual((await x.w.expect(200, a, 'GET', '/v1/profile/gender')).gender, { value: null, selfText: null, shown: false }); await x.w.expect(200, a, 'PUT', '/v1/profile/gender', { value: 'woman', shown: true }); assert.ok((await x.w.call(a, 'PUT', '/v1/profile/gender', { value: 'self_described', shown: true })).status >= 400); await x.w.expect(200, a, 'PUT', '/v1/profile/gender', { value: 'not_said', shown: true }); assert.equal((await x.w.expect(200, a, 'GET', '/v1/profile/gender')).gender.shown, false);
  await send(a, x); await live(a, x, 'document'); await x.w.expect(200, a, 'POST', '/v1/account/delete', { password: 'correct horse battery', confirm: 'delete my account' }); for (const t of ['trust_checks', 'live_sessions', 'review_cases', 'case_files', 'document_prints', 'photo_prints', 'profile_gender', 'integrity_signals']) assert.equal(await num(`SELECT count(*)::int AS n FROM ${t}`), 0, t);
});

test('an unclear document asks for one better picture, keeps the face part, and after two tries a reviewer gets what there is', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'); x.eyes.doc = { text: 'HELLO' }; const tilts = [pic(400), pic(400), pic(400)];
  const cam = async (d: string, side = 'front') => { const t = (await x.w.expect(200, a, 'POST', '/v1/checks/document/camera', { side })).camera.ticket; return (await x.w.expect(200, a, 'POST', '/v1/checks/document/camera/taken', { side, ticket: t, sha256: createHash('sha256').update(Buffer.from(d, 'base64')).digest('hex') })).camera.proof; }; const f1 = pic(700), f2 = pic(700);
  await send(a, x, { front: f1, frontProof: await cam(f1), tilts, fromFile: true, edited: true }); await live(a, x, 'document'); let s = await state(a, x); assert.equal(s.document.status, 'capturing'); assert.equal(s.document.reason, 'lines_unreadable'); assert.equal(s.document.livePassed, true); assert.equal((await caseOf(rev, x)).length, 0);
  assert.ok((await x.w.call(a, 'POST', '/v1/checks/document/again', {})).status >= 400); assert.ok((await x.w.call(a, 'POST', '/v1/checks/document/again', { front: pic(700), back: pic(700) })).status >= 400, 'a passport has no back');
  await again(a, x); assert.equal(await num(`SELECT count(*)::int AS n FROM case_files WHERE kind LIKE 'tilt%'`), 0, 'old tilted pictures go with the old picture'); x.eyes.doc = { portraitPoor: true }; assert.equal((await state(a, x)).document.status, 'capturing'); assert.equal(await num(`SELECT count(*)::int AS n FROM case_files WHERE source = 'gallery_import'`), 1, 'without a note it never counts as the camera'); await again(a, x, { front: f2, frontProof: await cam(f2), tilts });
  s = await state(a, x); assert.equal(s.document.status, 'under_review'); const [k] = await caseOf(rev, x), d = (await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {})).case; assert.deepEqual([d.report.lines, d.report.fromFile, d.report.edited, d.report.dob, d.sources.document.source], ['read', undefined, undefined, undefined, 'camera_capture']); assert.ok(d.images.tilt_1 && d.images.tilt_3 && d.images.selfie);
  await x.w.refused(409, 'DATES_DIFFER', rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-16' }); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' });
  assert.equal(await num('SELECT count(*)::int AS n FROM case_files'), 0); assert.equal(await num(`SELECT count(*)::int AS n FROM review_cases WHERE report ? 'dob'`), 0); assert.ok((await x.w.call(a, 'POST', '/v1/checks/document', { docType: 'passport', country: 'KG', front: pic(700), consent: true, tilts: [1, 2, 3, 4].map(() => pic(400)) })).status >= 400);
});

const importOf = async (m: Member, x: W, side = 'front', more: object = {}, file = Buffer.from(pic(900), 'base64')) => (await x.w.expect(200, m, 'POST', '/v1/checks/document/import', { side, file: file.toString('base64'), consent: true, ...more })).picture;
test('a photo from the gallery: the server says where it came from, an app cannot, and it confirms nothing by itself', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Bob Other'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer');
  // who may, and what is refused before anything is opened
  assert.equal((await x.w.call(null, 'POST', '/v1/checks/document/import', { side: 'front', file: pic(900), consent: true })).status, 401); assert.ok((await x.w.call(a, 'POST', '/v1/checks/document/import', { side: 'front', file: pic(900) })).status >= 400, 'no consent');
  assert.deepEqual(await importOf(a, x, 'front', {}, Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(400, 32)])), { problem: 'unsupported' }); assert.equal(x.eyes.opened, 0); assert.ok((await x.w.call(a, 'POST', '/v1/checks/document/import', { side: 'front', file: pic(900), consent: true, path: '../case_files/1' })).status >= 400, 'no paths');
  const p = await importOf(a, x, 'front', {}, Buffer.concat([Buffer.from(pic(900), 'base64'), Buffer.from('Photoshop')])); assert.deepEqual(p.issues, ['blurry']); assert.ok(p.image && p.proof && !p.proof.includes('gallery') && !Buffer.from(p.proof, 'base64url').includes('Photoshop'), 'sealed');
  // uploading changes nothing about the member, and nothing is kept
  assert.equal(await num('SELECT count(*)::int AS n FROM case_files'), 0); assert.equal(await num('SELECT count(*)::int AS n FROM trust_checks'), 0);
  // the app claims the opposite, and tilted pictures that make no sense for a gallery photo
  assert.ok((await x.w.call(a, 'POST', '/v1/checks/document', { docType: 'passport', country: 'KG', front: p.image, consent: true, source: 'camera_capture' })).status >= 400, 'there is no such field');
  const first = (await send(a, x, { front: p.image, frontProof: p.proof, fromFile: false, edited: false, tilts: [pic(400)], legalName: 'Ann Member' })).document; assert.equal(await num(`SELECT count(*)::int AS n FROM case_files WHERE kind LIKE 'tilt%'`), 0);
  const row = (await q(`SELECT source, facts, received_at, blob FROM case_files WHERE kind = 'document'`))[0] as unknown as { source: string; facts: Record<string, unknown>; received_at: Date; blob: Buffer }; assert.equal(row.source, 'gallery_import'); assert.deepEqual([row.facts.format, row.facts.fromWidth, row.facts.width, row.facts.program, row.facts.sha256], ['jpeg', 4000, 700, true, createHash('sha256').update(Buffer.from(p.image, 'base64')).digest('hex')]); assert.ok(Date.now() - row.received_at.getTime() < 60_000); assert.ok(!row.blob.includes(Buffer.from(p.image, 'base64').subarray(0, 40)), 'encrypted');
  // the same request again after a lost answer: the same case, no second one
  assert.equal((await send(a, x, { front: p.image, frontProof: p.proof, legalName: 'Ann Member' })).document.id, first.id); assert.equal(await num('SELECT count(*)::int AS n FROM review_cases'), 1);
  // no live pictures, no review: a photograph alone goes nowhere
  let s = await state(a, x); assert.equal(s.document.status, 'capturing'); assert.equal((await caseOf(rev, x)).length, 0); assert.ok((await x.w.call(rev, 'POST', `/v1/review/checks/${first.id}/open`, {})).status >= 400); assert.ok((await x.w.call(b, 'POST', `/v1/review/checks/${first.id}/open`, {})).status >= 400, 'another member'); assert.equal((await state(b, x)).document, null);
  await live(a, x, 'document'); s = await state(a, x); assert.equal(s.document.status, 'under_review'); assert.deepEqual([s.age.status, s.identity.status], ['under_review', 'under_review']); assert.equal(await num(`SELECT count(*)::int AS n FROM trust_checks WHERE status = 'verified'`) + await num(`SELECT count(*)::int AS n FROM identity_checks WHERE status = 'verified'`), 0, 'read, compared, and still nothing is confirmed');
  const d = (await x.w.expect(200, rev, 'POST', `/v1/review/checks/${first.id}/open`, {})).case; assert.equal(d.sources.document.source, 'gallery_import'); assert.equal(d.sources.document.facts.program, true); assert.equal(d.sources.document.facts.sha256, undefined); assert.ok(d.sources.document.receivedAt); assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'check_evidence_viewed'`), 1, 'opening is recorded');
  // the very same file on a second account is a reason to look
  await send(b, x, { front: p.image }); assert.equal(await num(`SELECT count(*)::int AS n FROM integrity_signals WHERE kind = 'replayed_picture'`), 1); assert.equal(await num(`SELECT count(*)::int AS n FROM case_files WHERE facts->>'note' = 'none'`), 1);
  await x.w.expect(200, a, 'POST', '/v1/checks/document/cancel', {}); assert.equal(await num(`SELECT count(*)::int AS n FROM case_files f JOIN review_cases k ON k.id = f.case_id WHERE k.id = '${first.id}'`), 0);
});

test('the note about a camera picture is for one member, one side, one file, once and not for long', { skip }, async () => {
  let now = Date.now(); const ring = keyringOf(new Map([[1, Buffer.alloc(32, 1)]])), P = new PictureProofs(ring, () => new Date(now)), A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b', sha = 'a'.repeat(64), t = P.ticket(A, 'front');
  assert.equal(P.ticketNumber(B, 'front', t), null); assert.equal(P.ticketNumber(A, 'back', t), null); assert.equal(P.ticketNumber(A, 'front', t.slice(0, -3) + 'AAA'), null); assert.ok(P.ticketNumber(A, 'front', t)); const n = P.taken(A, 'front', sha);
  assert.equal(P.read(A, 'front', n, sha)!.source, 'camera_capture'); for (const [u, s, h] of [[B, 'front', sha], [A, 'back', sha], [A, 'front', 'b'.repeat(64)]] as const) assert.equal(P.read(u, s, n, h), null); assert.equal(P.read(A, 'front', t, sha), null, 'a ticket is not a note');
  assert.equal(new PictureProofs(keyringOf(new Map([[1, Buffer.alloc(32, 2)]])), () => new Date(now)).read(A, 'front', n, sha), null, 'made with another key'); const g = P.write(A, 'front', { source: 'gallery_import', sha256: sha, facts: {} }); assert.equal(P.read(A, 'front', g, sha)!.source, 'gallery_import');
  const late = P.ticket(A, 'front'); now += 11 * 60_000; assert.equal(P.ticketNumber(A, 'front', late), null); now += 2 * 3_600_000; assert.equal(P.read(A, 'front', n, sha), null);
  const x = await start(), a = await x.w.member('Ann Member'), one = await importOf(a, x); // over the API: a gallery note cannot be turned into a camera one
  assert.ok((await x.w.call(a, 'POST', '/v1/checks/document/camera/taken', { side: 'front', ticket: one.proof, sha256: sha })).status >= 400);
});

test('front and back: both needed where the document has two, the same photo twice is refused, swapped sides are asked for again', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), f = await importOf(a, x), b = await importOf(a, x, 'back'), card = { docType: 'national_id', country: 'KG', consent: true };
  assert.ok((await x.w.call(a, 'POST', '/v1/checks/document', { ...card, front: f.image })).status >= 400, 'no back'); await x.w.refused(409, 'SAME_PICTURE', a, 'POST', '/v1/checks/document', { ...card, front: f.image, back: f.image }); assert.ok((await x.w.call(a, 'POST', '/v1/checks/document', { ...card, docType: 'passport', front: f.image, back: b.image })).status >= 400, 'a passport has one side');
  x.eyes.doc = { sidesAlike: true }; await x.w.expect(201, a, 'POST', '/v1/checks/document', { ...card, front: f.image, back: b.image, frontProof: f.proof, backProof: b.proof }); await live(a, x, 'document'); let s = await state(a, x); assert.deepEqual([s.document.status, s.document.reason, s.document.livePassed], ['capturing', 'wrong_side', true]);
  await q('TRUNCATE rate_limit_buckets'); x.eyes.doc = { linesInFront: true, portrait: false }; const f2 = await importOf(a, x), b2 = await importOf(a, x, 'back'); await again(a, x, { front: f2.image, back: b2.image, frontProof: f2.proof, backProof: b2.proof }); assert.equal((await state(a, x)).document.reason, 'wrong_side');
  x.eyes.doc = { sidesAlike: true }; const f3 = await importOf(a, x), last = { front: f3.image, frontProof: f3.proof }; await again(a, x, last); s = await state(a, x); assert.equal(s.document.status, 'under_review', 'after that a person looks, nobody is refused');
  await q('TRUNCATE rate_limit_buckets'); await again(a, x, last); assert.equal((await state(a, x)).document.status, 'under_review', 'sent twice counts once'); const [k] = await caseOf(rev, x); const d = (await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {})).case; assert.equal(d.report.sidesAlike, true); assert.deepEqual([d.sources.document.source, d.sources.document_back.source], ['gallery_import', 'gallery_import']);
  await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'again', reasonCode: 'picture_unclear' }); assert.equal(await num('SELECT count(*)::int AS n FROM case_files'), 0); await x.w.expect(201, a, 'POST', '/v1/checks/document', { ...card, front: f3.image, back: b2.image }); // a reviewer asked for better pictures: at once, no waiting
});

test('a reviewer sees that their own check waits for someone else, and whether there is anyone', { skip }, async () => {
  const x = await start(), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), own = async (m: Member) => (await x.w.expect(200, m, 'GET', '/v1/review/checks')).review; assert.deepEqual((await own(rev)).own, { waiting: 0, otherReviewers: 0 });
  await send(rev, x); await live(rev, x, 'document'); let r = await own(rev); assert.deepEqual([r.cases.length, r.own], [0, { waiting: 1, otherReviewers: 0 }]);
  const second = await x.w.staff('Sam Reviewer', 'identity_reviewer'); r = await own(rev); assert.deepEqual([r.cases.length, r.own.otherReviewers], [0, 1]); r = await own(second); assert.deepEqual([r.cases.length, r.own.waiting], [1, 0]);
});

test('the same live picture sent again after a lost answer counts once', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'); await photoOf(a, x); const l = (await x.w.expect(201, a, 'POST', '/v1/checks/live', { purpose: 'photo', consent: true })).live, image = pic();
  const one = (await x.w.expect(200, a, 'POST', `/v1/checks/live/${l.id}/frame`, { n: 1, image })).live, two = (await x.w.expect(200, a, 'POST', `/v1/checks/live/${l.id}/frame`, { n: 1, image })).live; assert.deepEqual([two.n, two.step], [one.n, one.step]); assert.ok((await x.w.call(a, 'POST', `/v1/checks/live/${l.id}/frame`, { n: 1, image: pic() })).status >= 400, 'another picture for the same movement does not'); assert.equal(await num('SELECT count(*)::int AS n FROM integrity_signals'), 0);
});

const body = (p: Made, challenge: string, more: object = {}) => ({ sod: p.sod.toString('base64'), dg1: p.dg1.toString('base64'), dg2: p.dg2.toString('base64'), ...(p.dg15 ? { dg15: p.dg15.toString('base64'), answer: p.signs(Buffer.from(challenge, 'hex')).toString('base64') } : {}), ...more });
test('passport chip: the official lists come by themselves; a genuine chip helps the reviewer, a false one stops everyone but an administrator, and nothing of it is kept', { skip }, async () => {
  const kg = new Country('KG'), de = new Country('DE'), fake = new Country('KG'), rest = ['AA', 'BB', 'CC'].map((c) => new Country(c)); try {
    const good = kg.signer(), bad = kg.signer(), forged = fake.signer(); kg.cancel(bad); const PHOTO = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(500, 7)]), mrz = zone({}).replace('\n', ''), other = zone({ number: 'ZZ7654321' }).replace('\n', '');
    const x = await start(), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), adm = await x.w.staff('Ada Admin', 'admin'), dec = { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' }; await q('TRUNCATE chip_trust, chip_trust_lists, chip_crl, chip_revoked, chip_updates CASCADE');
    const wait = async (name = 'Ann Member', doc: Partial<DocumentFacts> = {}) => { const m = await x.w.member(name); x.eyes.doc = doc; await send(m, x); await live(m, x, 'document'); return m; }, begin = async (m: Member) => (await x.w.expect(200, m, 'POST', '/v1/checks/chip/start', {})).chip, give = async (m: Member, p: Made, more: object = {}) => (await x.w.expect(200, m, 'POST', '/v1/checks/chip', body(p, (await begin(m)).challenge, more))).chip.result;
    const report = async (m: Member) => (await q('SELECT report FROM review_cases WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [m.id]))[0]!.report as Record<string, unknown>, end = (m: Member) => x.w.expect(200, m, 'POST', '/v1/checks/document/cancel', {});
    const asked: string[] = []; let file: Buffer | null = null; (x.checks as unknown as { sources: object }).sources = { list: async () => { if (!file) throw new Error('down'); return file; }, cancelled: async (u: string) => { asked.push(u); if (u.endsWith('KG.crl')) return kg.crl(); throw new Error('none'); } };

    // no list yet: the chip is read, and that is said honestly
    let a = await wait(); assert.ok((await x.w.call(a, 'POST', '/v1/checks/chip', body(passport(kg, good, mrz, PHOTO), '00'.repeat(8)))).status >= 400, 'not without asking for a number first'); const k0 = await begin(a); assert.deepEqual(k0.key, { number: 'AC1234567', dob: '900115', expiry: '340101' }); assert.match(k0.challenge, /^[0-9a-f]{16}$/); assert.equal(await give(a, passport(kg, good, mrz, PHOTO)), 'trust_list_missing');
    // the update: only administrators, one at a time, and a wrong file changes nothing
    for (const m of [a, rev]) for (const u of ['chip-update', 'chip-list']) assert.equal((await x.w.call(m, 'POST', `/v1/admin/${u}`, u === 'chip-list' ? { file: 'A'.repeat(1200) } : {})).status, 404); assert.equal((await x.w.call(rev, 'GET', '/v1/admin/chip-list')).status, 404);
    const view = async () => (await x.w.expect(200, adm, 'GET', '/v1/admin/chip-list')).list; await x.checks.updateLists(); assert.equal((await view()).problem, 'list_unreachable'); assert.equal((await view()).loaded, null); await x.checks.updateLists(); assert.equal(await num('SELECT count(*)::int AS n FROM chip_updates'), 1);
    file = zipOf('DE_ML.ml', list(de, de.signer(), [de, kg, ...rest].map((c) => c.cert))); await q(`UPDATE chip_updates SET tried_at = now() - interval '7 hours'`); const both = await Promise.all([x.checks.updateLists(), x.checks.updateLists()]); assert.equal(both.length, 2);
    const v = await view(); assert.equal(v.problem, null); assert.equal(v.loaded.certificates, 5); assert.equal(v.loaded.signedBy, 'DE'); assert.deepEqual(v.loaded.countries.map((c: { code: string; cancelled: string }) => [c.code, c.cancelled]), [['AA', 'none'], ['BB', 'none'], ['CC', 'none'], ['DE', 'none'], ['KG', 'current']]); assert.equal(asked.length, 5, 'fetched once although asked twice');
    await q(`UPDATE chip_updates SET tried_at = now() - interval '1 hour'`); file = Buffer.from('<html>moved</html>'); await x.w.expect(202, adm, 'POST', '/v1/admin/chip-update', {}); await x.w.refused(409, 'INVALID_STATE', adm, 'POST', '/v1/admin/chip-update', {}); await x.checks.settled(); assert.equal((await view()).problem, 'list_not_valid'); assert.equal((await view()).loaded.certificates, 5, 'the old list stays');

    // a genuine chip with its own key
    assert.equal(await give(a, passport(kg, good, mrz, PHOTO, 'rsa')), 'genuine'); let r = await report(a); assert.deepEqual([r.chipSame, r.chipFace, r.chipOriginal, r.chipCountry, r.chipCancelledChecked, r.chipExpired, r.adult], [true, 'yes', 'yes', 'KG', true, false, true]); assert.equal((await state(a, x)).document.chip, 'genuine'); assert.ok((await x.w.call(a, 'POST', '/v1/checks/chip/start', {})).status >= 400, 'once is enough');
    assert.equal((await state(a, x)).age.status, 'under_review', 'a chip never approves by itself'); let [k] = await caseOf(rev, x); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {}); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, dec); assert.equal((await state(a, x)).age.status, 'verified');
    const dump = JSON.stringify([await q('SELECT * FROM review_cases'), await q('SELECT * FROM trust_audit_events'), await q('SELECT * FROM verification_events'), await q('SELECT * FROM document_prints'), await q('SELECT * FROM case_files')]); assert.ok(!/AC1234567|900115|1990-01-15/.test(dump)); await q('DELETE FROM document_prints');

    // an answer counts for one number only; false, cancelled and foreign chips are noted, and only an administrator can go on
    a = await wait('Bea Member'); const c1 = (await begin(a)).challenge, p1 = passport(kg, good, mrz, PHOTO, 'ec'); await begin(a); assert.equal((await x.w.expect(200, a, 'POST', '/v1/checks/chip', body(p1, c1))).chip.result, 'genuine'); assert.equal((await report(a)).chipOriginal, 'no', 'an answer to an earlier number is a copy'); await end(a); await q('DELETE FROM document_prints');
    a = await wait('Cia Member'); assert.equal(await give(a, passport(fake, forged, mrz, PHOTO)), 'unknown_issuer'); const p2 = passport(kg, good, mrz, PHOTO), dg1 = Buffer.from(p2.dg1); dg1[60] = 0x41; assert.equal(await give(a, p2, { dg1: dg1.toString('base64') }), 'hash_mismatch');
    assert.equal(await num(`SELECT count(*)::int AS n FROM integrity_signals WHERE kind = 'chip_changed' AND user_id = $1`, [a.id]), 1); [k] = await caseOf(rev, x); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {}); await x.w.refused(409, 'INVALID_STATE', rev, 'POST', `/v1/review/checks/${k.id}/decision`, dec); await end(a); await q('DELETE FROM document_prints');
    a = await wait('Dia Member'); assert.equal(await give(a, passport(kg, bad, mrz, PHOTO)), 'certificate_revoked'); assert.equal(await give(a, passport(kg, good, mrz.replace(/KGZ/g, 'KAZ'), PHOTO)), 'country_mismatch'); assert.equal(await give(a, passport(kg, good, other, PHOTO)), 'genuine'); r = await report(a); assert.equal(r.chipSame, false, 'a real passport, but another one'); [k] = await caseOf(rev, x); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {}); await x.w.refused(409, 'INVALID_STATE', rev, 'POST', `/v1/review/checks/${k.id}/decision`, dec); await end(a); await q('DELETE FROM document_prints');

    // a page nobody could read: the chip gives the lines. A chip that says "under 18" closes at once.
    a = await wait('Eva Member', { text: 'HELLO' }); await again(a, x); await again(a, x); const k5 = await begin(a); assert.equal(k5.key, null, 'nothing was read, so the member types it'); assert.equal((await x.w.expect(200, a, 'POST', '/v1/checks/chip', body(passport(kg, good, zone({ dob: '120301' }).replace('\n', ''), PHOTO), k5.challenge))).chip.result, 'genuine');
    r = await report(a); assert.equal(r.adult, false); assert.equal(r.chipSame, null); assert.equal((await state(a, x)).age.hold, true); assert.equal((await x.w.call(a, 'POST', '/v1/checks/chip', { sod: 'x' })).status, 400, 'someone held by mistake can still use the chip');
  } finally { for (const c of [kg, de, fake, ...rest]) c.done(); }
});

test('stars and bug reports: one rating per person, read by administrators alone, never mailed', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Bob Viewer'), mod = await x.w.staff('Mo Moderator', 'moderator'), adm = await x.w.staff('Ada Admin', 'admin'), mails = x.w.outbox.length;
  assert.deepEqual((await x.w.expect(200, a, 'GET', '/v1/feedback')).feedback, { stars: null, text: null }); await x.w.expect(200, a, 'PUT', '/v1/feedback/rating', { stars: 3, text: 'Nice, but slow' }); await x.w.expect(200, a, 'PUT', '/v1/feedback/rating', { stars: 5 }); assert.deepEqual((await x.w.expect(200, a, 'GET', '/v1/feedback')).feedback, { stars: 5, text: 'Nice, but slow' }); await x.w.expect(200, b, 'PUT', '/v1/feedback/rating', { stars: 4 });
  for (const s of [0, 6, 2.5]) assert.equal((await x.w.call(a, 'PUT', '/v1/feedback/rating', { stars: s })).status, 400); const bug = { text: 'The button <b>does nothing</b>', place: 'home', device: 'S24' }; await x.w.expect(201, b, 'POST', '/v1/feedback/bug', bug); await x.w.expect(201, b, 'POST', '/v1/feedback/bug', bug);
  for (const m of [a, mod]) assert.equal((await x.w.call(m, 'GET', '/v1/admin/feedback')).status, 404); const f = (await x.w.expect(200, adm, 'GET', '/v1/admin/feedback')).feedback; assert.equal(f.average, 4.5); assert.equal(f.count, 2); assert.equal(f.bugs.length, 1, 'a double tap is one report'); assert.equal(f.ratings.length, 1);
  assert.equal((await x.w.call(a, 'POST', `/v1/admin/feedback/${f.bugs[0].id}/done`, {})).status, 404); await x.w.expect(200, adm, 'POST', `/v1/admin/feedback/${f.bugs[0].id}/done`, {}); assert.equal((await x.w.expect(200, adm, 'GET', '/v1/admin/feedback')).feedback.bugs.length, 0); assert.equal(x.w.outbox.length, mails, 'no mail');
  assert.ok(JSON.stringify(await x.w.expect(200, a, 'GET', '/v1/account/export')).includes('Nice, but slow')); await q('DELETE FROM users WHERE id = $1', [a.id]); assert.equal(await num(`SELECT count(*)::int AS n FROM app_feedback WHERE body = 'Nice, but slow'`), 0);
});

// ---- without a passport
const licence = { docType: 'driving_licence', country: 'DE' }, typed = { documentNumber: 'B-072 RRE 2I55', expiryDate: '2034-01-31' };
const opened = async (rev: Member, x: W, who: string) => { const k = (await caseOf(rev, x)).find((c: { displayName: string }) => c.displayName === who); return (await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {})).case; };
test('a driving licence without lines: the reviewer reads what software cannot, one licence confirms one account, and nothing typed is kept', { skip }, async () => {
  const x = await start(), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), none = { text: '', dates: [{ y: 1990, m: 1, d: 15 }, { y: 2034, m: 1, d: 31 }] }, ok = { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' }; await q('DELETE FROM document_prints');
  const a = await x.w.member('Ann Member'), b = await x.w.member('Bob Viewer'); x.eyes.doc = none; await send(a, x, { ...licence, legalName: 'Ann Member' }); await live(a, x, 'document'); let s = await state(a, x); assert.deepEqual([s.document.status, s.document.docType, s.document.country, s.document.hasChip], ['under_review', 'driving_licence', 'DE', false], 'no lines is normal here: nobody is asked for them'); assert.ok((await x.w.call(a, 'POST', '/v1/checks/chip/start', {})).status >= 400);
  let k = await opened(rev, x, 'Ann Member'); assert.equal(k.profile.id, 'DE:driving_licence'); assert.equal(k.report.lines, 'none'); assert.equal(k.report.adult, null); assert.ok(!('dates' in k.report) && !('dob' in k.report)); const url = `/v1/review/checks/${k.id}/decision`;
  for (const more of [{}, { documentNumber: typed.documentNumber }, { expiryDate: typed.expiryDate }, { ...typed, documentNumber: '- -' }, { ...typed, expiryDate: '2034-02-31' }]) assert.equal((await x.w.call(rev, 'POST', url, { ...ok, ...more })).status, 400, JSON.stringify(more));
  await x.w.refused(410, 'EXPIRED', rev, 'POST', url, { ...ok, ...typed, expiryDate: '2024-01-31' }); await x.w.refused(409, 'CHECK_AGAIN', rev, 'POST', url, { ...ok, ...typed, dateOfBirth: '1990-01-16' }); assert.equal((await state(a, x)).age.status, 'under_review');
  await x.w.expect(200, rev, 'POST', url, { ...ok, ...typed, confirmed: [...yes, 'name_matches_profile'], identity: true, expectedName: 'Ann Member' }); s = await state(a, x); assert.deepEqual([s.age.status, s.identity.status, s.live.status, s.photo.status], ['verified', 'verified', 'not_started', 'not_started'], 'each result stands alone');
  // the same licence on another account, written in another way
  await send(b, x, licence); await live(b, x, 'document'); k = await opened(rev, x, 'Bob Viewer'); await x.w.refused(409, 'IDENTITY_TAKEN', rev, 'POST', `/v1/review/checks/${k.id}/decision`, { ...ok, documentNumber: 'b072rre2i55', expiryDate: '2034-01-31' }); assert.equal((await state(b, x)).age.status, 'under_review');
  await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { ...ok, documentNumber: 'N0001X99999', noExpiry: true }); assert.equal((await state(b, x)).age.status, 'verified'); assert.notEqual((await state(b, x)).identity.status, 'verified', 'age alone never becomes identity');
  const dump = JSON.stringify([await q('SELECT * FROM review_cases'), await q('SELECT * FROM trust_audit_events'), await q('SELECT * FROM verification_events'), await q('SELECT * FROM document_prints'), await q('SELECT * FROM identity_checks')]); assert.ok(!/B072|072 RRE|1990-01-15|2034-01-31|N0001X/i.test(dump)); assert.equal(await num(`SELECT count(*)::int AS n FROM review_cases WHERE report ? 'dates' OR report ? 'dob'`), 0); assert.equal(await num('SELECT count(*)::int AS n FROM case_files'), 0);
  // other members learn the result, never which document or country
  const card = JSON.stringify(await x.w.expect(200, b, 'POST', '/v1/discovery/profile', { username: a.username })); assert.ok(/Age/i.test(card)); assert.ok(!/licen|driving|passport|"DE"|German/i.test(card));
});
test('a North American licence: the barcode is a second reading, never a proof; unreadable asks again, expired asks for another document', { skip }, async () => {
  const x = await start(), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), us = { docType: 'driving_licence', country: 'US', back: pic(700) }, bar = (dob = '01151990', exp = '01152034') => `@\n\x1e\rANSI 636000100002DL00410278ZV03190008DLDAQT64235789\nDCSMEMBER\nDACANN\nDBB${dob}\nDBA${exp}\nDCGUSA\r`; await q('DELETE FROM document_prints');
  const a = await x.w.member('Ann Member'); x.eyes.doc = { text: '', barcode: null }; await send(a, x, us); await live(a, x, 'document'); let s = await state(a, x); assert.deepEqual([s.document.status, s.document.reason], ['capturing', 'barcode_unreadable']);
  x.eyes.doc = { text: zone({}), barcode: bar() }; await again(a, x, { back: pic(700) }); s = await state(a, x); assert.equal(s.document.status, 'under_review'); const k = await opened(rev, x, 'Ann Member'); assert.deepEqual([k.report.source, k.report.lines, k.report.adult, k.report.stateSame, k.report.kindSame], ['barcode', 'read', true, true, true]);
  await x.w.refused(409, 'DATES_DIFFER', rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-16' }); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' }); assert.equal((await state(a, x)).age.status, 'verified');
  const b = await x.w.member('Bob Viewer'); x.eyes.doc = { text: '', barcode: bar('01151990', '01152024') }; await send(b, x, us); await live(b, x, 'document'); s = await state(b, x); assert.deepEqual([s.document.status, s.document.reason, s.age.hold], ['needs_action', 'document_expired', false]);
  x.eyes.doc = { text: '', barcode: bar('01152012') }; await send(b, x, us); await live(b, x, 'document'); assert.equal((await state(b, x)).age.hold, true, 'under 18 closes at once, whatever the document');
});
test('only documents with a profile are taken, each with its own sides; a card sent as another kind or from another country is shown to the reviewer', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), front = pic(700), back = pic(700), c = await x.w.member('Cia Tester'), post = async (b: object, i: number) => (await x.w.call(i < 5 ? a : c, 'POST', '/v1/checks/document', { front, consent: true, ...b })).status; await q('DELETE FROM document_prints');
  for (const [i, b] of [{ docType: 'national_id', country: 'IN', back }, { docType: 'driving_licence', country: 'BR', back }, { docType: 'student_card', country: 'KG' }, { docType: 'national_id', country: 'KG' }, { docType: 'passport', country: 'KG', back }, { docType: 'passport' }, { docType: 'passport', country: 'ZZ' }, { docType: 'passport', country: 'kg' }].entries()) assert.equal(await post(b, i), 400, JSON.stringify({ ...b, back: undefined }));
  const list = (await x.w.expect(200, a, 'GET', '/v1/checks/documents')).documents.countries; assert.deepEqual(list.IN.documents.map((d: { type: string }) => d.type), ['passport', 'driving_licence', 'travel_document']);
  const D = (s: string) => s + checkDigit(s), td1 = (land: string) => { const l1 = `ID${land}${D('AN1234567')}${'<'.repeat(15)}`, h = `${D('900115')}F${D('340101')}${land}${'<'.repeat(11)}`; return `${l1}\n${h}${checkDigit(l1.slice(5, 30) + h.slice(0, 7) + h.slice(8, 15) + h.slice(18, 29))}\n${'MEMBER<<ANN'.padEnd(30, '<')}`; };
  await q('TRUNCATE rate_limit_buckets'); const go = async (m: Member, more: object, text: string) => { x.eyes.doc = { text }; await send(m, x, more); await live(m, x, 'document'); return opened(rev, x, m === a ? 'Ann Member' : 'Bob Viewer'); }, dec = { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' };
  let k = await go(a, { docType: 'national_id', country: 'DE', back }, td1('AUT')); assert.deepEqual([k.report.stateSame, k.report.kindSame], [false, true]); await x.w.expect(200, a, 'POST', '/v1/checks/document/cancel', {});
  k = await go(a, { docType: 'national_id', country: 'AT', back }, td1('AUT')); assert.deepEqual([k.report.stateSame, k.report.kindSame, k.profile.can.includes('chip')], [true, true, true]); assert.equal((await state(a, x)).document.hasChip, true); assert.ok((await x.w.expect(200, a, 'POST', '/v1/checks/chip/start', {})).chip.key.number === 'AN1234567'); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, dec);
  const b = await x.w.member('Bob Viewer'); k = await go(b, { docType: 'residence_permit', country: 'AT', back }, td1('AUT')); assert.equal(k.report.usedElsewhere, true, 'the same card under another name is the same card'); await x.w.refused(409, 'IDENTITY_TAKEN', rev, 'POST', `/v1/review/checks/${k.id}/decision`, dec);
  await x.w.expect(200, b, 'POST', '/v1/checks/document/cancel', {}); k = await go(b, { docType: 'travel_document', country: 'KG' }, zone({ number: 'TD7654321' })); assert.equal(k.report.kindSame, true); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, dec); assert.equal((await state(b, x)).age.status, 'verified');
});
test('without any document: the account works, nothing is held against the person, and people who know them can never confirm a name or an age', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Bob Viewer'); await photoOf(a, x); await live(a, x); const s = await state(a, x); assert.equal(s.live.status, 'verified'); assert.deepEqual([s.age.status, s.age.hold, s.identity.status, s.document], ['not_started', false, 'not_started', null], 'a live person is not an identity and not an age');
  await x.w.connect(a, b); assert.ok(JSON.stringify(await x.w.expect(200, a, 'GET', '/v1/connections')).includes('Bob Viewer'), 'they really know each other');
  assert.deepEqual([(await state(a, x)).age.status, (await state(a, x)).identity.status], ['not_started', 'not_started']); assert.equal((await x.w.call(a, 'GET', '/v1/profile')).status, 200); assert.equal(await num('SELECT count(*)::int AS n FROM integrity_signals WHERE user_id = $1', [a.id]), 0);
  const seen = JSON.stringify(await x.w.expect(200, b, 'POST', '/v1/discovery/profile', { username: a.username })); assert.ok(!/unverified|no document|not verified/i.test(seen), 'missing checks are never shown to others');
  for (const body of [{ dimension: 'age', shown: true }, { dimension: 'live', shown: true, status: 'verified' }]) { const r = await x.w.call(a, 'PUT', '/v1/checks/shown', body); if (body.dimension === 'age') assert.equal((await state(a, x)).age.status, 'not_started'); else assert.equal(r.status, 400); }
});

test('a member made reviewer while checks are waiting is told once, never about their own check, and not when they could review already', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), boss = await x.w.staff('Boss Admin', 'admin'), sam = await x.w.member('Sam Member'), eve = await x.w.member('Eve Member');
  const told = (id: string) => num(`SELECT count(*)::int AS n FROM notification_outbox WHERE event_type = 'check_waiting' AND recipient_user_id = $1`, [id]), role = (id: string, r: string, on: boolean) => x.w.expect(200, boss, 'POST', `/v1/admin/members/${id}/role`, { role: r, on });
  await role(eve.id, 'identity_reviewer', true); assert.equal(await told(eve.id), 0, 'nothing is waiting'); await role(eve.id, 'identity_reviewer', false);
  await photoOf(a, x); x.eyes.steps = []; let l = (await x.w.expect(201, a, 'POST', '/v1/checks/live', { purpose: 'photo', consent: true })).live; const id = l.id; while (l.status === 'open') { x.eyes.steps.push(l.step); l = (await x.w.expect(200, a, 'POST', `/v1/checks/live/${id}/frame`, { n: l.n, image: pic(), virtualCamera: true })).live; } await x.checks.settled(); await x.w.expect(201, a, 'POST', '/v1/checks/photo/review', { consent: true });
  await role(sam.id, 'identity_reviewer', true); assert.equal(await told(sam.id), 1); await role(sam.id, 'identity_reviewer', true); await role(sam.id, 'admin', true); assert.equal(await told(sam.id), 1, 'once');
  await role(a.id, 'identity_reviewer', true); assert.equal(await told(a.id), 0, 'never about their own');
});

test('an older request for a live meeting: the reviewer asks for pictures instead, the member is told, the queue shows that they came, and confirming them closes it', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), url = `/v1/review/identity/${a.id}`;
  await x.w.expect(200, a, 'POST', '/v1/identity/request', {}); const row = async () => (await x.w.expect(200, rev, 'GET', '/v1/review/identity')).queue[0]; assert.equal((await row()).pictures, false);
  await x.w.expect(200, rev, 'POST', `${url}/claim`, {}); await x.w.expect(200, rev, 'POST', `${url}/decision`, { decision: 'need_info', reasonCode: 'send_pictures' });
  const i = (await x.w.expect(200, a, 'GET', '/v1/trust')).trust.identity; assert.equal(i.status, 'needs_info'); assert.equal(i.reasonCode, 'send_pictures'); assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE event_type = 'check_decided' AND recipient_user_id = $1`, [a.id]), 1);
  await send(a, x, { legalName: 'Ann Member' }); await live(a, x, 'document'); assert.equal((await row()).pictures, true);
  const [k] = await caseOf(rev, x), d = (await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/open`, {})).case; assert.ok(d.images.document && d.images.selfie);
  await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'approve', confirmed: [...yes, 'name_matches_profile'], dateOfBirth: '1990-01-15', identity: true, expectedName: 'Ann Member' });
  const now = (await x.w.expect(200, a, 'GET', '/v1/trust')).trust.identity; assert.equal(now.status, 'verified'); assert.equal((await row()).status, 'verified', 'nothing is left open');
});

test('one document, two accounts: the reviewer is told, only an administrator sees which account, the member gets a clear reason, and the document is free again once the first confirmation is taken back', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Ann Member'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), boss = await x.w.staff('Boss Admin', 'admin'), dec = { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' };
  const open = async (r: Member) => { const [k] = await caseOf(r, x); return (await x.w.expect(200, r, 'POST', `/v1/review/checks/${k.id}/open`, {})).case; };
  await send(a, x); await live(a, x, 'document'); let k = await open(rev); assert.equal(k.taken, false); assert.deepEqual(k.others, []); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, dec);
  await send(b, x); await live(b, x, 'document'); k = await open(rev); assert.equal(k.taken, true); assert.deepEqual(k.others, [], 'a reviewer does not learn whose'); await x.w.refused(409, 'IDENTITY_TAKEN', rev, 'POST', `/v1/review/checks/${k.id}/decision`, dec);
  await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k.id}/decision`, { decision: 'reject', reasonCode: 'document_already_used' }); let s = await state(b, x); assert.equal(s.age.reason, 'document_already_used'); assert.equal(s.document.canAppeal, true); assert.ok(!JSON.stringify(s).includes(a.username!)); assert.equal((await state(a, x)).age.status, 'verified', 'the first account is not touched');
  await send(b, x, { appeal: 'It is my own passport, the other account is not mine.' }); await live(b, x, 'document'); k = await open(boss); assert.deepEqual(k.others.map((o: { username: string; confirmed: boolean }) => [o.username, o.confirmed]), [[a.username, true]]); await x.w.refused(409, 'IDENTITY_TAKEN', boss, 'POST', `/v1/review/checks/${k.id}/decision`, dec);
  // a restricted account keeps the document: a new account is no way around a restriction
  await x.w.expect(200, boss, 'POST', `/v1/review/members/${a.id}/revoke-check`, { dimension: 'age', reasonCode: 'impersonation_confirmed' }); await x.w.expect(200, boss, 'POST', `/v1/admin/members/${a.id}/block`, { reason: 'used a document of someone else', days: 7 }); await x.w.refused(409, 'IDENTITY_TAKEN', boss, 'POST', `/v1/review/checks/${k.id}/decision`, dec);
  await x.w.expect(200, boss, 'POST', `/v1/admin/members/${a.id}/unblock`, { reason: 'settled' }); await x.w.expect(200, boss, 'POST', `/v1/review/checks/${k.id}/decision`, dec); s = await state(b, x); assert.equal(s.age.status, 'verified'); assert.equal(await num('SELECT count(*)::int AS n FROM document_prints WHERE approved'), 1, 'still one account for one document');
});

// ------------------------------------------------------------------ audit of 2026-12-27
test('a camera ticket counts once, also after a restart and on a second server, and a request repeated after a lost answer gets the same result', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), sha = 'a'.repeat(64), other = 'b'.repeat(64), took = (c: typeof x.checks, ticket: string, s = sha) => c.cameraTook(a.id, 'front', ticket, s);
  const second = new ChecksService(await db(), { vision: x.eyes, keyring: keyringOf(new Map([[1, Buffer.alloc(32, 7)]])), fingerprintKey: KEY }); // another process with the same settings
  const o = await x.checks.openCamera(a.id, 'front'); assert.ok(o.ok); const t = o.value.ticket;
  assert.ok((await took(x.checks, t)).ok); assert.ok((await took(x.checks, t)).ok, 'the first answer was lost'); assert.ok((await took(second, t)).ok, 'also when another server answers');
  for (const c of [x.checks, second]) { const r = await took(c, t, other); assert.ok(!r.ok && r.code === 'EXPIRED', 'never for another picture'); }
  const two = await x.checks.openCamera(a.id, 'front'); assert.ok(two.ok); const both = await Promise.all([took(x.checks, two.value.ticket, sha), took(second, two.value.ticket, other)]); assert.equal(both.filter((r) => r.ok).length, 1, 'at the same moment');
});
test('a note counts for one case: the same picture sent into another case is "not known", never a camera picture again', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), front = pic(700), sha = createHash('sha256').update(Buffer.from(front, 'base64')).digest('hex'), way = async () => (await q(`SELECT f.source, f.facts FROM case_files f JOIN review_cases k ON k.id = f.case_id WHERE f.kind = 'document' AND k.status = 'capturing'`))[0] as { source: string; facts: { note?: string } };
  const t = (await x.w.expect(200, a, 'POST', '/v1/checks/document/camera', { side: 'front' })).camera.ticket, frontProof = (await x.w.expect(200, a, 'POST', '/v1/checks/document/camera/taken', { side: 'front', ticket: t, sha256: sha })).camera.proof;
  const one = (await send(a, x, { front, frontProof, tilts: [pic(400)] })).document.id; assert.equal((await way()).source, 'camera_capture'); assert.equal(await num(`SELECT count(*)::int AS n FROM case_files WHERE kind LIKE 'tilt%'`), 1);
  assert.equal((await send(a, x, { front, frontProof, tilts: [pic(400)] })).document.id, one, 'repeated after a lost answer'); assert.equal((await way()).source, 'camera_capture');
  await x.w.expect(200, a, 'POST', '/v1/checks/document/cancel', {}); const two = (await send(a, x, { front, frontProof, tilts: [pic(400)] })).document.id; assert.notEqual(two, one); assert.deepEqual([(await way()).source, (await way()).facts.note], ['gallery_import', 'none']); assert.equal(await num(`SELECT count(*)::int AS n FROM case_files WHERE kind LIKE 'tilt%'`), 0);
});
test('one document, two accounts waiting at the same time: whoever is confirmed second is refused, also when the first reading knew of nobody else', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), b = await x.w.member('Ann Member'), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), dec = { decision: 'approve', confirmed: yes, dateOfBirth: '1990-01-15' };
  await send(a, x); await live(a, x, 'document'); await send(b, x); await live(b, x, 'document'); // a was read before b existed
  const id = async (m: Member) => String((await q(`SELECT id FROM review_cases WHERE user_id = $1 AND status = 'under_review'`, [m.id]))[0]!.id), ka = await id(a), kb = await id(b); assert.equal((await q(`SELECT report->>'usedElsewhere' AS u FROM review_cases WHERE id = $1`, [ka]))[0]!.u, 'false');
  for (const k of [kb, ka]) await x.w.expect(200, rev, 'POST', `/v1/review/checks/${k}/open`, {}); await x.w.expect(200, rev, 'POST', `/v1/review/checks/${kb}/decision`, dec);
  const r = await x.w.call(rev, 'POST', `/v1/review/checks/${ka}/decision`, dec); assert.equal(r.json.error?.code, 'IDENTITY_TAKEN'); assert.equal((await state(a, x)).age.status, 'under_review'); assert.equal(await num(`SELECT count(*)::int AS n FROM trust_checks WHERE dimension = 'age' AND status = 'verified'`), 1);
});
test('without the key that notices one document on two accounts, the document check is not offered; the photo check stays', { skip }, async () => {
  const x = await start({ idv: { fingerprintKey: null, providers: {}, indiaAssessed: false } }), a = await x.w.member('Ann Member'); assert.deepEqual((await state(a, x)).available, { photo: true, document: false, auto: 'off' });
  for (const [path, body] of [['document', { docType: 'passport', country: 'KG', front: pic(700), consent: true }], ['document/import', { side: 'front', file: pic(900), consent: true }], ['document/camera', { side: 'front' }]] as const) assert.equal((await x.w.call(a, 'POST', `/v1/checks/${path}`, body)).json.error.code, 'REVIEW_UNAVAILABLE', path);
});
test('an older database: the document check is not offered instead of failing half way, and readiness names what is missing', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), p = await db(), names = async () => (await checkCoreSchema(p)).map((m) => `${m.migration}: ${m.object}`); assert.deepEqual(await names(), [], 'a complete database');
  const without = async (off: string, on: string, want: string[]) => { await p.query(off); try { assert.deepEqual(await names(), want); } finally { await p.query(on); } };
  await p.query('ALTER TABLE case_files RENAME COLUMN source TO source_x'); try { assert.equal((await state(a, x)).available.document, false); assert.equal((await state(a, x)).available.photo, true); assert.deepEqual(await names(), ['0065_picture_source: column case_files.source', '0065_picture_source: constraint case_files_source_check'].slice(0, 1)); } finally { await p.query('ALTER TABLE case_files RENAME COLUMN source_x TO source'); }
  const kinds = (extra: string) => `ALTER TABLE case_files DROP CONSTRAINT case_files_kind_check; ALTER TABLE case_files ADD CONSTRAINT case_files_kind_check CHECK (kind IN ('document','document_back','selfie','selfie_2','selfie_3'${extra}))`;
  await without(kinds(''), kinds(",'tilt_1','tilt_2','tilt_3'"), ['0062_document_tilt: constraint case_files_kind_check']);
  await without('ALTER TABLE review_cases DISABLE TRIGGER review_cases_closed', 'ALTER TABLE review_cases ENABLE TRIGGER review_cases_closed', ['0064_more_documents: trigger review_cases_closed']);
  await without('ALTER TABLE case_files DISABLE ROW LEVEL SECURITY', 'ALTER TABLE case_files ENABLE ROW LEVEL SECURITY', ['0058_trust_checks: row level security on case_files']);
  assert.deepEqual(await names(), []); assert.equal((await state(a, x)).available.document, true);
});
test('many large uploads at once: the fifth is told "busy" before it is read, and the places are free again afterwards', { skip }, async () => {
  const x = await start(), a = await x.w.member('Ann Member'), body = { side: 'front', file: pic(900), consent: true }; let go = () => {}; const wait = new Promise<void>((r) => { go = r; }), real = x.checks.importPicture.bind(x.checks); let inside = 0;
  x.checks.importPicture = async (...p: Parameters<typeof real>) => { inside++; await wait; return real(...p); };
  const four = [1, 2, 3, 4].map(() => x.w.call(a, 'POST', '/v1/checks/document/import', body)); while (inside < 4) await new Promise((r) => setTimeout(r, 10));
  const fifth = await x.w.call(a, 'POST', '/v1/checks/document/import', body); assert.deepEqual([fifth.status, fifth.json.picture], [200, { problem: 'busy' }]); assert.equal(inside, 4); assert.equal((await x.w.call(null, 'POST', '/v1/checks/document/import', body)).status, 401, 'who is not signed in is refused first');
  go(); for (const r of await Promise.all(four)) assert.equal(r.status, 200); x.checks.importPicture = real; for (let i = 0; i < 6; i++) assert.ok((await importOf(a, x)).image, 'free again');
});

test('automatic: a camera picture where everything agrees is confirmed at once, age and name, without a reviewer; anything unclear goes to a person with the reason; nothing is ever refused by software', { skip }, async () => {
  const x = await start({ auto: 'on' }), rev = await x.w.staff('Rita Reviewer', 'identity_reviewer'), page = { dob: true, expiry: true, number: true, name: true };
  const cam = async (m: Member, d: string) => { const t = (await x.w.expect(200, m, 'POST', '/v1/checks/document/camera', { side: 'front' })).camera.ticket; return (await x.w.expect(200, m, 'POST', '/v1/checks/document/camera/taken', { side: 'front', ticket: t, sha256: createHash('sha256').update(Buffer.from(d, 'base64')).digest('hex') })).camera.proof; };
  const go = async (m: Member, doc: Partial<DocumentFacts>, o: { camera?: boolean; more?: object } = {}) => { x.eyes.doc = { printed: page, ...doc }; const front = pic(700); await q('TRUNCATE rate_limit_buckets'); await send(m, x, { front, ...(o.camera === false ? {} : { frontProof: await cam(m, front) }), legalName: 'Ann Member', ...o.more }); await live(m, x, 'document'); return state(m, x); };
  const told = () => num(`SELECT count(*)::int AS n FROM notification_outbox WHERE event_type = 'check_waiting'`), person = async (m: Member) => (await q(`SELECT report->'person' AS p FROM review_cases WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`, [m.id]))[0]!.p;
  const a = await x.w.member('Ann Member'); let s = await go(a, {}); assert.equal(s.available.auto, 'on'); assert.deepEqual([s.document.status, s.age.status, s.identity.status], ['approved', 'verified', 'verified']); assert.equal(await told(), 0); assert.equal(await num('SELECT count(*)::int AS n FROM case_files'), 0, 'the pictures are gone'); assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE event_type = 'check_decided' AND recipient_user_id = $1`, [a.id]), 1);
  const dump = JSON.stringify([await q('SELECT * FROM review_cases'), await q('SELECT * FROM trust_audit_events'), await q('SELECT * FROM verification_events'), await q('SELECT * FROM identity_checks')]); assert.ok(!/AC1234567|900115|1990-01-15|"dob":"/.test(dump)); const i = (await q('SELECT * FROM identity_checks WHERE user_id = $1', [a.id]))[0]!; assert.equal(i.reviewer_id, null); assert.ok((i.checks as string[]).includes('by_software'));
  assert.equal((await x.w.expect(200, rev, 'GET', '/v1/review/checks')).review.approved.find((r: { dimension: string }) => r.dimension === 'age').auto, true, 'reviewers see that it was automatic, and can take it back');
  // each doubt alone is enough for a person
  let n = 0; const doubt = async (code: string, doc: Partial<DocumentFacts>, o: { camera?: boolean; name?: string } = {}) => { const m = await x.w.member(o.name ?? 'Ann Member'); s = await go(m, { text: zone({ number: `BD${1000000 + n++}` }), ...doc }, o); assert.deepEqual([s.document.status, s.age.status], ['under_review', 'under_review'], code); const p = (await person(m)) as string[]; assert.ok(p.includes(code), `${code}: ${p.join()}`); if (code !== 'used_elsewhere') assert.equal(p.length, 1, p.join()); return m; };
  await doubt('not_camera', {}, { camera: false }); assert.deepEqual(s.document.tips, ['not_camera']); assert.ok(await told() > 0); await doubt('name_differs', {}, { name: 'Ann Other' }); await doubt('name_differs', {}, { name: 'Ann' }); await doubt('face_unclear', { toSelfie: 0.45 }); await doubt('page_unclear', { printed: null }); await doubt('page_unclear', { printed: { ...page, dob: false } }); await doubt('looks_copied', { colourless: true });
  await doubt('used_elsewhere', { text: zone({}) }); assert.deepEqual(s.document.tips, [], 'the member is not told about another account'); assert.equal(await num('SELECT count(*)::int AS n FROM document_prints WHERE approved'), 1);
  const young = await x.w.member('Ann Member'); s = await go(young, { text: zone({ number: 'YY1000001', dob: '120301' }) }); assert.deepEqual([s.document.status, s.age.hold], ['under_review', true], 'under 18 closes at once and a person decides');
  // middle names on the document are fine; after a refusal or a revoked result a person decides
  const mid = await x.w.member('Ann Member'); s = await go(mid, { text: zone({ number: 'MM1000001', name: 'MEMBER<<ANN<MARIE' }) }); assert.equal(s.identity.status, 'verified');
  await x.w.expect(200, rev, 'POST', `/v1/review/members/${mid.id}/revoke-check`, { dimension: 'age', reasonCode: 'new_evidence' }); s = await go(mid, { text: zone({ number: 'MM1000001', name: 'MEMBER<<ANN<MARIE' }) }, { more: { legalName: undefined } }); assert.equal(s.age.status, 'under_review'); assert.deepEqual(await person(mid), ['history']);
});

test('automatic, chip: a genuine chip that agrees finishes the case at once, also where only the chip may decide', { skip }, async () => {
  const kg = new Country('KG'), de = new Country('DE'); try {
    const x = await start({ auto: 'chip' }), good = kg.signer(), PHOTO = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(500, 7)]), rest = ['AA', 'BB', 'CC'].map((c) => new Country(c)); await q('TRUNCATE chip_trust, chip_trust_lists, chip_crl, chip_revoked, chip_updates CASCADE'); const file = zipOf('DE_ML.ml', list(de, de.signer(), [de, kg, ...rest].map((c) => c.cert)));
    (x.checks as unknown as { sources: object }).sources = { list: async () => file, cancelled: async (u: string) => { if (u.endsWith('KG.crl')) return kg.crl(); throw new Error('none'); } }; await x.checks.updateLists(); for (const c of rest) c.done();
    const go = async (name: string, number: string) => { const m = await x.w.member(name); x.eyes.doc = { text: zone({ number }) }; await send(m, x, { legalName: 'Ann Member' }); await live(m, x, 'document'); assert.equal((await state(m, x)).document.status, 'under_review'); const c = (await x.w.expect(200, m, 'POST', '/v1/checks/chip/start', {})).chip.challenge; assert.equal((await x.w.expect(200, m, 'POST', '/v1/checks/chip', body(passport(kg, good, zone({ number }).replace('\n', ''), PHOTO, 'ec'), c))).chip.result, 'genuine'); return state(m, x); };
    let s = await go('Ann Member', 'CH1000001'); assert.deepEqual([s.document.status, s.age.status, s.identity.status], ['approved', 'verified', 'verified']); s = await go('Bob Viewer', 'CH1000002'); assert.deepEqual([s.document.status, s.document.tips], ['under_review', ['name_differs']]); x.eyes.chipLike = 0.2; s = await go('Ann Member', 'CH1000003'); assert.equal(s.document.status, 'under_review', 'the genuine passport of someone else');
  } finally { kg.done(); de.done(); }
});
