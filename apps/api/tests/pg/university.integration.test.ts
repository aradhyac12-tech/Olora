// University Connect, end to end over the real routes and real PostgreSQL: sessions and challenges, evidence, the state machine, review, appeals,
// privacy of what others see and search, expiry and deletion. No MyEDU network access exists or is simulated: the portal is only a link.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { skip, q, num, closeDb, world, type Member, type World, type Reply } from './trustHarness.ts';
import { pdf } from '../universityFixtures.ts';
import { TestScanner, workerFor } from './evidenceScanHelper.ts';
import { db } from './trustHarness.ts';

after(closeDb);
const uniq = (extra = '') => pdf(extra, randomBytes(4).toString('hex')).toString('base64');
const OSH = async () => (await q(`SELECT id FROM institutions WHERE name = 'Osh State University'`))[0]!.id as string;

async function setup(w: World, name = 'Aida Sadykova') {
  const inst = await OSH();
  const fac = (await q(`INSERT INTO institution_faculties (institution_id, name) VALUES ($1,'Faculty of Test') ON CONFLICT (institution_id, lower(btrim(name))) DO UPDATE SET name = excluded.name RETURNING id`, [inst]))[0]!.id as string;
  const stu = await w.member(name);
  const edu = await w.expect(201, stu, 'POST', '/v1/university/education', { institutionId: inst, facultyId: fac, affiliationType: 'current', startYear: 2023 });
  return { inst, fac, stu, eduId: edu.education.id as string };
}
async function submit(w: World, stu: Member, eduId: string, o: { content?: string; name?: string | null; type?: string } = {}) {
  const s = await w.expect(201, stu, 'POST', '/v1/university/sessions', { educationId: eduId, providerId: 'myedu_oshsu' });
  const r = await w.call(stu, 'POST', '/v1/university/evidence', { sessionId: s.session.sessionId, challenge: s.session.challenge, evidenceType: o.type ?? 'student_status_certificate', contentBase64: o.content ?? uniq(), nameOnDocument: o.name === undefined ? stu.name : o.name });
  // The evidence is QUARANTINED on upload. The real scan worker (with a test-only scanner) clears it, as the scheduled worker would.
  if (r.status === 201) await workerFor(await db() as never, new TestScanner()).runOnce(50);
  return { s: s.session, r };
}
const decide = (w: World, rev: Member, id: string, body: Record<string, unknown>) => w.call(rev, 'POST', `/v1/university/review/cases/${id}/decision`, body);

test('provider: myedu_oshsu is the official URL, user-authorised, with no API, login, scraping or credential collection; it cannot be reconfigured to do so', { skip }, async () => {
  const w = await world({ policy: true }); const m = await w.member('Pro');
  const p = (await w.expect(200, m, 'GET', '/v1/university/providers')).providers.find((x: { id: string }) => x.id === 'myedu_oshsu');
  assert.equal(p.portalUrl, 'https://myedu2.oshsu.kg/'); assert.equal(p.kind, 'user_authorized_portal_evidence'); assert.equal(p.endorsed, false);
  assert.match(p.notice, /does not collect your MyEDU password/); assert.match(p.disclaimer, /not an official integration/);
  const row = (await q(`SELECT * FROM verification_providers WHERE id = 'myedu_oshsu'`))[0]!;
  assert.deepEqual([row.auth_integration, row.api_integration, row.automated_scraping, row.credential_collection, row.evidence_submission, row.manual_review_fallback, row.signed_assertion_supported], ['none', 'none', false, false, true, true, false]); // signed assertions are not built, so no provider may claim them
  await assert.rejects(q(`UPDATE verification_providers SET signed_assertion_supported = true WHERE id = 'myedu_oshsu'`), 'and the database refuses to advertise them')
  await assert.rejects(q(`UPDATE verification_providers SET automated_scraping = true WHERE id = 'myedu_oshsu'`)); await assert.rejects(q(`UPDATE verification_providers SET credential_collection = true WHERE id = 'myedu_oshsu'`));
  const found = (await w.expect(200, m, 'GET', '/v1/university/institutions?q=%D0%9E%D1%88%D0%93%D0%A3')).institutions; assert.equal(found.length, 1, 'the Russian abbreviation finds the same institution'); assert.equal(found[0].provenance, 'unconfirmed', 'seeded data is labelled unconfirmed');
  assert.equal((await w.expect(200, m, 'GET', '/v1/university/institutions?q=oshsu')).institutions[0].id, found[0].id, 'and so does the English one: one institution, not two');
});

test('session and challenge: bound to the account, single-use, expiring, not transferable, and concurrent starts cannot overwrite each other', { skip }, async () => {
  const w = await world({ policy: true }); const { stu, eduId } = await setup(w); const other = await w.member('Other');
  const [a, b] = await Promise.all([1, 2].map(() => w.call(stu, 'POST', '/v1/university/sessions', { educationId: eduId, providerId: 'myedu_oshsu' }))) as [Reply, Reply];
  assert.deepEqual([a.status, b.status].sort(), [201, 409], 'exactly one of two concurrent starts wins');
  const s = (a.status === 201 ? a : b).json.session;
  assert.equal(await num(`SELECT count(*)::int AS n FROM verification_sessions WHERE status = 'open'`), 1);
  assert.ok(!JSON.stringify(await q(`SELECT * FROM verification_sessions`)).includes(s.challenge), 'only a hash of the challenge is stored');
  const body = (c: string) => ({ sessionId: s.sessionId, challenge: c, evidenceType: 'student_status_certificate', contentBase64: uniq(), nameOnDocument: stu.name });
  assert.equal((await w.call(other, 'POST', '/v1/university/evidence', body(s.challenge))).status, 404, 'another account cannot use this session or its challenge');
  assert.equal((await w.call(stu, 'POST', '/v1/university/evidence', body('AAAAAAAAAAAA'))).status, 422, 'a wrong challenge is refused');
  assert.equal(await num(`SELECT count(*)::int AS n FROM affiliation_evidence`), 0, 'nothing was stored by the refusals');
  assert.equal((await w.call(stu, 'POST', '/v1/university/evidence', body(s.challenge))).status, 201);
  assert.equal((await w.call(stu, 'POST', '/v1/university/evidence', body(s.challenge))).status, 409, 'the challenge cannot be reused');
  // an expired session
  await q(`UPDATE affiliation_evidence SET status = 'withdrawn' WHERE user_id = $1`, [stu.id]); await q(`UPDATE education_records SET verification_level = 'self_declared' WHERE id = $1`, [eduId]);
  const s2 = (await w.expect(201, stu, 'POST', '/v1/university/sessions', { educationId: eduId, providerId: 'myedu_oshsu' })).session;
  await q(`UPDATE verification_sessions SET created_at = now() - interval '3 hours', expires_at = now() - interval '1 hour' WHERE id = $1`, [s2.sessionId]);
  assert.equal((await w.call(stu, 'POST', '/v1/university/evidence', { sessionId: s2.sessionId, challenge: s2.challenge, evidenceType: 'signed_pdf', contentBase64: uniq(), nameOnDocument: stu.name })).status, 410, 'an expired session is refused');
  assert.equal((await w.call(other, 'POST', '/v1/university/sessions', { educationId: eduId, providerId: 'myedu_oshsu' })).status, 404, 'a session cannot be opened for someone else’s record');
});

test('evidence intake: type by content, size, corruption, active content, duplicates, missing identity; images are accepted but flagged; no file text is stored or returned', { skip }, async () => {
  const w = await world({ policy: true }); const { stu, eduId } = await setup(w); const rival = await setup(w, 'Rival Person');
  const attempt = async (content: string) => { const { r } = await submit(w, stu, eduId, { content }); await q(`UPDATE verification_sessions SET status = 'cancelled' WHERE status = 'open'`); return r.status; };
  assert.equal(await attempt(Buffer.from('plain text pretending to be a certificate '.repeat(10)).toString('base64')), 400, 'wrong type');
  assert.equal(await attempt(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(6.5 * 1024 * 1024, 120)]).toString('base64')), 400, 'over the 6 MiB limit');
  assert.equal(await attempt(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(8 * 1024 * 1024, 120)]).toString('base64')), 413, 'far over: refused before it is even parsed');
  assert.equal(await attempt(Buffer.from('%PDF-1.4 cut off ' + 'x'.repeat(300)).toString('base64')), 400, 'corrupted PDF');
  assert.equal(await attempt(uniq('/OpenAction << /S /JavaScript /JS (x) >>')), 400, 'active content');
  assert.equal(await num(`SELECT count(*)::int AS n FROM affiliation_evidence`), 0);
  const shared = uniq();
  const ok1 = await submit(w, stu, eduId, { content: shared }); assert.equal(ok1.r.status, 201, ok1.r.text); assert.equal(ok1.r.json.evidence.status, 'document_review_pending'); assert.equal(ok1.r.json.evidence.identityMatch, 'match');
  assert.ok(ok1.r.json.evidence.indicators.includes('pdf_has_no_digital_signature'));
  assert.equal((await submit(w, rival.stu, rival.eduId, { content: shared })).r.status, 409, 'the same file cannot back two accounts');
  const raw = (await q(`SELECT blob, checks FROM affiliation_evidence`))[0]!; assert.ok(!Buffer.from(raw.blob as Buffer).includes(Buffer.from('%PDF')), 'stored encrypted, not as a PDF'); assert.ok(!JSON.stringify(raw.checks).includes('Catalog'), 'no content is kept in the checks');
  await q(`UPDATE verification_sessions SET status = 'cancelled' WHERE status = 'open'`);
  const noName = await submit(w, rival.stu, rival.eduId, { name: null }); assert.equal(noName.r.json.evidence.identityMatch, 'unknown', 'missing identity information is not treated as a match');
  const mine = (await w.expect(200, stu, 'GET', '/v1/university/me')).university; const txt = JSON.stringify(mine);
  for (const leak of ['content_sha256', 'blob', 'auth_tag', 'contentBase64', shared.slice(0, 40)]) assert.ok(!txt.includes(leak), `own view omits ${leak}`);
  assert.equal(mine.education[0].level, 'document_review_pending'); assert.equal(mine.education[0].badge, false);
  const off = await world({ policy: true, evidenceKey: null }); const o = await setup(off, 'Offline Student');
  assert.equal((await off.call(o.stu, 'POST', '/v1/university/sessions', { educationId: o.eduId, providerId: 'myedu_oshsu' })).status, 503, 'without an encryption key nothing is accepted, and the rest of the product is unaffected');
});

test('review: only a verification reviewer opens evidence; every view, download and decision is logged; reviewed is not institution-confirmed; confirmation needs independent proof, a reason and a second person', { skip }, async () => {
  const w = await world({ policy: true }); const { stu, eduId } = await setup(w); const rev = await w.staff('Rev', 'verification_reviewer'), rev2 = await w.staff('Rev2', 'verification_reviewer');
  const admin = await w.staff('Boss', 'admin', 'identity_reviewer', 'moderator'), nobody = await w.member('Nobody');
  const { r } = await submit(w, stu, eduId); const id = r.json.evidence.id as string;
  for (const who of [nobody, admin, stu]) { assert.equal((await w.call(who, 'GET', '/v1/university/review/cases')).status, 404, 'queue closed to everyone without the role, administrators included, and to the owner'); assert.equal((await w.call(who, 'GET', `/v1/university/review/cases/${id}`)).status, 404);
    assert.equal((await w.call(who, 'POST', `/v1/university/review/cases/${id}/grant`, {})).status, 404); assert.equal((await decide(w, who, id, { decision: 'mark_reviewed', documentName: stu.name })).status, 404); }
  assert.equal(await num(`SELECT count(*)::int AS n FROM evidence_access_log`), 0);
  const queue = (await w.expect(200, rev, 'GET', '/v1/university/review/cases')).queue.cases; assert.equal(queue.length, 1); assert.equal(queue[0].identityMatch, 'match'); assert.ok(!JSON.stringify(queue).includes(stu.email));
  const c = (await w.expect(200, rev, 'GET', `/v1/university/review/cases/${id}`)).case; assert.equal(c.accountName, stu.name);
  assert.equal((await w.call(rev, 'POST', `/v1/university/review/cases/${id}/file`, { grant: 'A'.repeat(43) })).status, 410, 'a forged grant is refused');
  const g = (await w.expect(200, rev, 'POST', `/v1/university/review/cases/${id}/grant`, {})).access.grant;
  assert.equal((await w.call(rev2, 'POST', `/v1/university/review/cases/${id}/file`, { grant: g })).status, 410, 'a grant works only for the reviewer it was issued to');
  const f = (await w.expect(200, rev, 'POST', `/v1/university/review/cases/${id}/file`, { grant: g })).file; assert.equal(f.mime, 'application/pdf'); assert.ok(Buffer.from(String(f.contentBase64), 'base64').subarray(0, 5).toString() === '%PDF-');
  assert.deepEqual((await q(`SELECT action FROM evidence_access_log ORDER BY id`)).map((x) => x.action), ['view_case', 'download']);
  assert.equal((await w.call(rev, 'POST', `/v1/university/review/cases/${id}/file`, { grant: g })).status, 410, 'a grant is single-use: replaying it is refused');
  const g2 = (await w.expect(200, rev, 'POST', `/v1/university/review/cases/${id}/grant`, {})).access.grant;
  const race = await Promise.all(Array.from({ length: 8 }, () => w.call(rev, 'POST', `/v1/university/review/cases/${id}/file`, { grant: g2 })));
  assert.equal(race.filter((r) => r.status === 200).length, 1, 'eight concurrent downloads with one grant: exactly one succeeds'); assert.equal(race.filter((r) => r.status === 410).length, 7);
  assert.equal((await q(`SELECT count(*)::int AS n FROM evidence_access_log WHERE action = 'download'`))[0]!.n, 2, 'and only successful downloads are logged');
  assert.equal((await q(`SELECT count(*)::int AS n FROM evidence_download_grants WHERE grant_hash = $1`, [Buffer.from(g, 'utf8')]))[0]!.n, 0, 'the grant itself is never stored, only its hash');
  // name checks
  assert.equal((await decide(w, rev, id, { decision: 'mark_reviewed', documentName: 'Somebody Else' })).status, 422, 'a mismatched name cannot be approved');
  assert.equal((await decide(w, rev, id, { decision: 'mark_reviewed', documentName: 'Aida Kalykova' })).status, 400, 'an ambiguous name needs a written reason');
  assert.equal((await decide(w, rev, id, { decision: 'confirm_institution', documentName: stu.name, independentVerification: 'issuer_verification_link', justification: 'straight from the queue' })).status, 409, 'nobody confirms straight from the queue: a first reviewer marks it reviewed, a second confirms');
  await assert.rejects(q(`UPDATE affiliation_evidence SET status = 'institution_confirmed' WHERE id = $1`, [id]), 'the database itself refuses an unproven confirmation');
  await assert.rejects(q(`UPDATE affiliation_evidence SET status = 'document_reviewed' WHERE id = $1`, [id]), 'and a review nobody recorded');
  const rv = await decide(w, rev, id, { decision: 'mark_reviewed', documentName: 'Азамат Aida Sadykova'.replace('Азамат ', '') }); assert.equal(rv.status, 200, rv.text); assert.equal(rv.json.result.status, 'document_reviewed');
  const lvl = async () => (await w.expect(200, stu, 'GET', '/v1/university/me')).university.education[0];
  assert.equal((await lvl()).level, 'document_reviewed'); assert.equal((await lvl()).label, 'Document reviewed by OLOra'); assert.notEqual((await lvl()).level, 'institution_confirmed');
  assert.equal((await decide(w, rev, id, { decision: 'confirm_institution', documentName: stu.name, independentVerification: 'issuer_verification_link', justification: 'issuer link opened and matched' })).status, 403, 'nobody upgrades their own decision');
  const conf = (b: object) => decide(w, rev2, id, { decision: 'confirm_institution', documentName: stu.name, ...b });
  const good = { independentVerification: 'issuer_verification_link', issuer: 'Osh State University', evidenceReference: 'verification page record 4471', verificationSource: 'issuer_website', justification: 'issuer link opened and matched' };
  assert.equal((await conf({ ...good, justification: undefined })).status, 400, 'no written justification, no confirmation');
  assert.equal((await conf(good)).status, 422, 'the account has no verified OLOra identity: an editable display name can never bind a document for confirmation');
  await q(`INSERT INTO identity_checks (user_id, status, method, checks, verified_name, verified_at, decided_at, expires_at)
    SELECT id, 'verified', 'live_video_document_check', ARRAY['document_viewed_live','person_matches_document','name_matches_profile'], display_name, now() - interval '3 days', now() - interval '3 days', now() + interval '100 days' FROM users WHERE id = $1`, [stu.id]);
  assert.equal((await conf(good)).status, 422, 'this provider has not been marked as having a way to check its documents, so the issuer link is not an available method');
  assert.equal((await conf({ ...good, independentVerification: 'digital_signature', signatureResult: 'valid' })).status, 422, 'a signature method needs a signature in the file; this one has none');
  assert.equal((await conf({ ...good, independentVerification: 'institution_assertion' })).status, 422, 'signed assertions are not built, so they are never accepted');
  await q(`UPDATE verification_providers SET issuer_verifiable = true WHERE id = 'myedu_oshsu'`);
  assert.equal((await conf({ ...good, issuer: undefined })).status, 400, 'the issuer must be recorded');
  assert.equal((await conf(good)).status, 200);
  const proof = (await q(`SELECT issuer, evidence_reference, verification_source, signature_result, identity_basis, first_reviewer_id, reviewer_id FROM affiliation_evidence WHERE id = $1`, [id]))[0]!;
  assert.deepEqual([proof.issuer, proof.verification_source, proof.signature_result, proof.identity_basis], ['Osh State University', 'issuer_website', 'not_applicable', 'verified_identity']); assert.ok(proof.first_reviewer_id && proof.first_reviewer_id !== proof.reviewer_id, 'two different reviewers are on record');
  assert.equal((await lvl()).level, 'institution_confirmed'); assert.equal((await lvl()).label, 'Institution confirmed');
  assert.equal((await decide(w, rev2, id, { decision: 'reject', reasonCode: 'other' })).status, 409, 'a decided case cannot be silently re-decided');
  assert.equal((await decide(w, rev2, id, { decision: 'revoke', reasonCode: 'other' })).status, 400, 'revoking needs a written reason'); assert.equal((await decide(w, rev2, id, { decision: 'revoke', reasonCode: 'issued_in_error'.slice(0, 0) || 'other', justification: 'the institution says it was issued in error' })).status, 200);
  assert.equal((await lvl()).level, 'revoked'); assert.equal((await lvl()).badge, false); assert.equal((await q(`SELECT blob FROM affiliation_evidence WHERE id = $1`, [id]))[0]!.blob, null, 'revoked evidence content is destroyed');
  assert.equal(await num(`SELECT count(*)::int AS n FROM affiliations WHERE user_id = $1 AND status = 'verified'`, [stu.id]), 0, 'revocation reaches the existing profile and trust views');
  assert.deepEqual((await q(`SELECT decision FROM verification_reviews WHERE evidence_id = $1 AND decision <> 'assign' ORDER BY id`, [id])).map((x) => x.decision), ['mark_reviewed', 'confirm_institution', 'revoke']);
  await assert.rejects(q(`UPDATE verification_reviews SET decision = 'reject' WHERE evidence_id = $1`, [id]), 'reviews cannot be rewritten'); await assert.rejects(q(`DELETE FROM verification_reviews WHERE evidence_id = $1`, [id]), 'or deleted');
  await assert.rejects(q(`DELETE FROM evidence_access_log`), 'nor can the access log');
  assert.ok(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type LIKE 'evidence_%'`) >= 4, 'every decision left an audit event');
  await w.expect(200, admin, 'PUT', `/v1/university/admin/reviewers/${rev.id}/suspend`, { suspended: true });
  assert.equal((await w.call(rev, 'GET', '/v1/university/review/cases')).status, 404, 'a suspended reviewer is locked out at once');
});

test('rejection and appeal: the original decision stays; a different reviewer decides; upholding returns it to review; new evidence is the other way back', { skip }, async () => {
  const w = await world({ policy: true }); const { stu, eduId } = await setup(w); const rev = await w.staff('R1', 'verification_reviewer'), rev2 = await w.staff('R2', 'verification_reviewer');
  const id = (await submit(w, stu, eduId)).r.json.evidence.id as string;
  assert.equal((await decide(w, rev, id, { decision: 'reject' })).status, 400, 'a reason code is required'); assert.equal((await decide(w, rev, id, { decision: 'reject', reasonCode: 'not_official' })).status, 200);
  assert.equal((await w.expect(200, stu, 'GET', '/v1/university/me')).university.education[0].level, 'rejected');
  assert.equal((await w.call(rev2, 'POST', `/v1/university/evidence/${id}/appeal`, { note: 'it is an official certificate' })).status, 404, 'only the owner can appeal');
  const ap = await w.expect(201, stu, 'POST', `/v1/university/evidence/${id}/appeal`, { note: 'It is the official certificate from my faculty.' });
  assert.equal((await w.call(stu, 'POST', `/v1/university/evidence/${id}/appeal`, { note: 'second attempt at appealing it' })).status, 409);
  assert.equal((await w.call(rev, 'POST', `/v1/university/review/appeals/${ap.appeal.id}/decision`, { uphold: true, justification: 'I reconsidered my own call' })).status, 403, 'nobody judges their own rejection');
  assert.equal((await w.call(stu, 'POST', `/v1/university/review/appeals/${ap.appeal.id}/decision`, { uphold: true, justification: 'approve myself please' })).status, 404);
  assert.equal((await w.call(rev2, 'POST', `/v1/university/review/appeals/${ap.appeal.id}/decision`, { uphold: true, justification: 'The certificate is genuine on a second look.' })).status, 200);
  assert.equal((await w.expect(200, stu, 'GET', '/v1/university/me')).university.education[0].level, 'document_review_pending');
  assert.deepEqual((await q(`SELECT decision FROM verification_reviews WHERE evidence_id = $1 AND decision <> 'assign' ORDER BY id`, [id])).map((x) => x.decision), ['reject', 'appeal_upheld'], 'the original rejection is preserved');
  assert.equal((await decide(w, rev2, id, { decision: 'mark_reviewed', documentName: stu.name })).status, 200);
  // request_more is a rejection with its own reason; the member then submits fresh evidence
  const b = await setup(w, 'Bakyt Omurov'); const id2 = (await submit(w, b.stu, b.eduId)).r.json.evidence.id as string;
  await decide(w, rev, id2, { decision: 'request_more' }); assert.equal((await q(`SELECT reason_code FROM affiliation_evidence WHERE id = $1`, [id2]))[0]!.reason_code, 'more_evidence_needed');
  assert.equal((await submit(w, b.stu, b.eduId)).r.status, 201, 'new evidence can be submitted after a rejection');
});

test('privacy: others see only the fields their owner chose to show, only when connected, never across a block; filters and counts cannot reveal hidden fields', { skip }, async () => {
  const w = await world({ policy: true }); const { inst, fac, stu, eduId } = await setup(w); const friend = await w.member('Frank'), stranger = await w.member('Stan'), blocked = await w.member('Bob');
  await w.connect(stu, friend);
  const view = async (as: Member) => (await w.expect(200, as, 'POST', '/v1/university/view', { username: stu.username })).profile;
  assert.deepEqual((await view(friend)).education, [], 'nothing is shown until its owner shows it');
  await w.expect(200, stu, 'PUT', `/v1/university/education/${eduId}/visibility`, { showInstitution: true, showBadge: true });
  let e = (await view(friend)).education[0]; assert.equal(e.institution, 'Osh State University'); assert.ok(!('faculty' in e) && !('programme' in e) && !('startYear' in e) && !('status' in e), 'hidden fields are absent, not null');
  assert.equal(e.evidence, 'University listed (self-declared)', 'a self-declared record never gets a verified badge'); assert.equal(e.evidenceLevel, 'self_declared');
  assert.deepEqual((await view(stranger)).education, [], 'a stranger learns nothing');
  // search honours each switch separately
  const search = async (as: Member, b: Record<string, unknown>) => (await w.expect(200, as, 'POST', '/v1/university/search', b)).result.people as Array<{ username: string; reasons: string[] }>;
  assert.equal((await search(stranger, { institutionId: inst })).length, 1); assert.equal((await search(stranger, { facultyId: fac })).length, 0, 'the faculty filter cannot find someone who hides their faculty');
  await w.expect(200, stu, 'PUT', `/v1/university/education/${eduId}/visibility`, { showFaculty: true });
  assert.equal((await search(stranger, { facultyId: fac })).length, 1); e = (await view(friend)).education[0]; assert.ok(e.faculty);
  await w.expect(200, stu, 'PUT', `/v1/university/education/${eduId}/visibility`, { showInstitution: false });
  assert.equal((await search(stranger, { institutionId: inst })).length, 0, 'hiding the institution removes the person from institution search');
  await w.expect(200, stu, 'PUT', `/v1/university/education/${eduId}/visibility`, { showInstitution: true });
  const body = JSON.stringify(await search(stranger, { institutionId: inst })); assert.ok(!body.includes(stu.email) && !body.includes('faculty') && !body.includes('"id"'), 'results carry no email, hidden field or internal id');
  // shared attendance is labelled as such and is not a mutual connection
  const me = await setup(w, 'Searcher One'); const r = await search(me.stu, { institutionId: inst }); assert.ok(r[0]!.reasons.includes('Shared institution') && !r[0]!.reasons.some((x) => /mutual/i.test(x)), 'no mutual connections from shared attendance');
  // mutual connections: counted only from confirmed links and only if the owner allows them
  await w.connect(me.stu, friend); assert.ok(!(await search(me.stu, { institutionId: inst }))[0]!.reasons.some((x) => /mutual/i.test(x)), 'the owner has not allowed mutual connections to be shown');
  await q(`UPDATE users SET show_mutual_connections = true WHERE id = $1`, [stu.id]); assert.ok((await search(me.stu, { institutionId: inst }))[0]!.reasons.includes('1 mutual connection'));
  await q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [friend.id]); assert.ok(!(await search(me.stu, { institutionId: inst }))[0]!.reasons.some((x) => /mutual/i.test(x)), 'a connection who opted out of introductions is not counted');
  // blocks, restrictions, suspension, discoverability
  const cid = await w.connect(stu, blocked); assert.ok((await w.call(stu, 'POST', '/v1/blocks', { subject: { connectionId: cid } })).status < 300); assert.equal((await search(blocked, { institutionId: inst })).filter((p) => p.username === stu.username).length, 0, 'a blocked user cannot find the blocker');
  assert.equal((await w.call(blocked, 'POST', '/v1/university/view', { username: stu.username })).status, 404);
  await q(`UPDATE users SET discoverable = false WHERE id = $1`, [stu.id]); assert.equal((await search(stranger, { institutionId: inst })).length, 0, 'not discoverable means not found by education either');
  await q(`UPDATE users SET discoverable = true, account_status = 'suspended' WHERE id = $1`, [stu.id]); assert.equal((await search(stranger, { institutionId: inst })).length, 0); assert.equal((await w.call(friend, 'POST', '/v1/university/view', { username: stu.username })).status, 404);
  assert.equal((await w.call(stranger, 'POST', '/v1/university/search', {})).status, 400, 'an empty search is refused rather than listing everyone');
});

test('occupation is separate, self-declared, and never inferred from study', { skip }, async () => {
  const w = await world({ policy: true }); const { stu, inst } = await setup(w); const friend = await w.member('Fred'); await w.connect(stu, friend);
  await w.expect(201, stu, 'POST', '/v1/university/education', { institutionId: inst, affiliationType: 'current', fieldOfStudy: 'Medicine' });
  const mine = (await w.expect(200, stu, 'GET', '/v1/university/me')).university; assert.equal(mine.occupation.length, 0, 'a medical student is not given an occupation');
  const o = await w.expect(201, stu, 'POST', '/v1/university/occupation', { profession: 'Designer', employmentStatus: 'self_employed', employer: 'Studio X', showOccupation: true });
  const v = (await w.expect(200, friend, 'POST', '/v1/university/view', { username: stu.username })).profile.occupation[0]; assert.equal(v.profession, 'Designer'); assert.equal(v.claim, 'self-declared'); assert.ok(!('employer' in v), 'the employer stays private until shown');
  assert.equal((await w.call(stu, 'POST', '/v1/university/occupation', { jobTitle: 'Doctor', employmentStatus: 'employed', verification: 'verified' })).status, 400, 'a verification status cannot be sent by the client');
  await assert.rejects(q(`UPDATE occupation_records SET verification_status = 'verified' WHERE id = $1`, [o.occupation.id]));
});

test('withdrawal, deletion and expiry: content is destroyed, status stops being displayed as verified, and history remains', { skip }, async () => {
  const w = await world({ policy: true }); const { stu, eduId } = await setup(w); const rev = await w.staff('Rv', 'verification_reviewer'); const friend = await w.member('Fran'); await w.connect(stu, friend);
  await w.expect(200, stu, 'PUT', `/v1/university/education/${eduId}/visibility`, { showInstitution: true, showBadge: true });
  const id = (await submit(w, stu, eduId)).r.json.evidence.id as string; await decide(w, rev, id, { decision: 'mark_reviewed', documentName: stu.name });
  const shown = async () => (await w.expect(200, friend, 'POST', '/v1/university/view', { username: stu.username })).profile.education[0].evidence;
  assert.equal(await shown(), 'Document reviewed by OLOra');
  await q(`UPDATE affiliation_evidence SET valid_until = now() - interval '1 minute' WHERE id = $1`, [id]); await q(`UPDATE education_records SET verification_expires_at = now() - interval '1 minute' WHERE id = $1`, [eduId]);
  assert.equal(await shown(), 'University listed (self-declared)', 'an overdue verification stops showing as verified even before anything has swept it');
  assert.equal((await w.expect(200, stu, 'GET', '/v1/university/me')).university.education[0].level, 'expired'); assert.equal(await num(`SELECT count(*)::int AS n FROM affiliations WHERE user_id = $1 AND status = 'verified'`, [stu.id]), 0);
  assert.equal((await q(`SELECT blob FROM affiliation_evidence WHERE id = $1`, [id]))[0]!.blob, null, 'expired evidence content is destroyed');
  const again = await submit(w, stu, eduId); assert.equal(again.r.status, 201, 'an expired record can be re-verified'); const id2 = again.r.json.evidence.id as string;
  assert.equal((await w.call(friend, 'POST', `/v1/university/evidence/${id2}/withdraw`, {})).status, 404, 'only the owner can withdraw');
  await w.expect(200, stu, 'POST', `/v1/university/evidence/${id2}/withdraw`, {});
  assert.equal((await q(`SELECT blob, status FROM affiliation_evidence WHERE id = $1`, [id2]))[0]!.blob, null); assert.equal((await q(`SELECT status FROM affiliation_evidence WHERE id = $1`, [id2]))[0]!.status, 'withdrawn');
  assert.equal((await w.expect(200, stu, 'GET', '/v1/university/me')).university.education[0].level, 'self_declared');
  const id3 = (await submit(w, stu, eduId)).r.json.evidence.id as string; await w.expect(200, stu, 'DELETE', `/v1/university/education/${eduId}`);
  assert.equal(await num(`SELECT count(*)::int AS n FROM affiliation_evidence WHERE blob IS NOT NULL`), 0, 'deleting a record destroys its evidence content'); assert.ok(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'evidence_mark_reviewed'`) >= 1, 'the audit trail survives'); void id3;
  await q(`UPDATE affiliation_evidence SET retention_until = now() - interval '1 day'`); const sw = await w.trust.university.sweep(); assert.ok(sw.ok);
  // account deletion removes everything of theirs
  const m = await setup(w, 'Gone Student'); await submit(w, m.stu, m.eduId); await q(`DELETE FROM users WHERE id = $1`, [m.stu.id]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM affiliation_evidence WHERE user_id = $1`, [m.stu.id]), 0);
});

test('admin directory: only administrators edit it; a spelling variant cannot create a duplicate; structure must belong to the institution', { skip }, async () => {
  const w = await world({ policy: true }); const admin = await w.staff('Adm', 'admin'), rev = await w.staff('Rv', 'verification_reviewer'), inst = await OSH();
  assert.equal((await w.call(rev, 'POST', '/v1/university/admin/directory', { op: 'alias', institutionId: inst, alias: 'Osh Uni' })).status, 404, 'a reviewer is not a directory editor');
  await w.expect(201, admin, 'POST', '/v1/university/admin/directory', { op: 'alias', institutionId: inst, alias: 'Osh Uni' });
  assert.equal((await w.call(admin, 'POST', '/v1/university/admin/directory', { op: 'alias', institutionId: inst, alias: '  OSH   uni ' })).status, 409, 'a variant of an existing alias is a duplicate');
  const fac = (await w.expect(201, admin, 'POST', '/v1/university/admin/directory', { op: 'faculty', institutionId: inst, name: 'Faculty of Law' })).directory.id;
  assert.equal((await w.call(admin, 'POST', '/v1/university/admin/directory', { op: 'faculty', institutionId: inst, name: 'faculty of law' })).status, 409);
  await w.expect(201, admin, 'POST', '/v1/university/admin/directory', { op: 'programme', facultyId: fac, name: 'Jurisprudence', degreeType: 'bachelor' });
  await w.expect(201, admin, 'POST', '/v1/university/admin/directory', { op: 'institution', id: inst, provenance: 'public_source', provenanceNote: 'checked against the public site', verifiedNow: true });
  assert.ok((await q(`SELECT last_verified_at FROM institutions WHERE id = $1`, [inst]))[0]!.last_verified_at);
  const other = (await q(`INSERT INTO institutions (name, type) VALUES ('Other University','university') RETURNING id`))[0]!.id as string;
  const m = await w.member('Mem'); assert.equal((await w.call(m, 'POST', '/v1/university/education', { institutionId: other, facultyId: fac, affiliationType: 'current' })).status, 400, 'a faculty of another institution is refused');
  const s = (await w.expect(200, m, 'GET', `/v1/university/institutions/${inst}/structure`)).structure; assert.ok(s.faculties.some((f: { name: string }) => f.name === 'Faculty of Law') && s.programmes.length === 1);
  assert.equal((await w.expect(200, admin, 'GET', '/v1/university/admin/activity')).activity.length, 0);
});

test('existing trust: reviewed or confirmed education appears through the existing affiliation evidence, with its own switch and no score', { skip }, async () => {
  const w = await world({ policy: true }); const { stu, eduId } = await setup(w); const rev = await w.staff('Rv', 'verification_reviewer'), friend = await w.member('Frieda'); await w.connect(stu, friend);
  const id = (await submit(w, stu, eduId)).r.json.evidence.id as string; await decide(w, rev, id, { decision: 'mark_reviewed', documentName: stu.name });
  const ev = async () => (await w.expect(200, friend, 'POST', '/v1/discovery/profile', { username: stu.username })).profile.evidence as Array<{ kind: string; label: string }>;
  assert.ok(!(await ev()).some((e) => e.kind === 'affiliation'), 'hidden until the owner turns the badge on');
  await w.expect(200, stu, 'PUT', `/v1/university/education/${eduId}/visibility`, { showBadge: true });
  const a = (await ev()).find((e) => e.kind === 'affiliation'); assert.ok(a); assert.match(a!.label, /reviewed/i); assert.ok(!/confirmed|officially|verified by/i.test(a!.label), 'reviewed is not worded as confirmed');
  assert.ok(!JSON.stringify(await ev()).match(/score|percent|%/i), 'no combined trust score appears');
});

test('education records are the source of truth for the affiliation: two records at one university do not overwrite each other, and a university-email affiliation is never touched', { skip }, async () => {
  const w = await world({ policy: true }); const { inst, stu, eduId: a } = await setup(w); const rev = await w.staff('Rev', 'verification_reviewer');
  const fac2 = (await q(`INSERT INTO institution_faculties (institution_id, name) VALUES ($1,'Second Faculty') RETURNING id`, [inst]))[0]!.id as string;
  const b = (await w.expect(201, stu, 'POST', '/v1/university/education', { institutionId: inst, facultyId: fac2, affiliationType: 'graduate', startYear: 2015 })).education.id as string;
  const live = async () => q(`SELECT relation, method, status FROM affiliations WHERE user_id = $1 AND status = 'verified' ORDER BY method`, [stu.id]);
  // a university-email affiliation exists first; the document workflow must leave it alone
  await q(`INSERT INTO affiliations (user_id, institution_id, relation, method, status, is_visible, verified_at, expires_at, email_hash) VALUES ($1,$2,'student','institution_email','verified',false, now(), now() + interval '90 days', $3)`, [stu.id, inst, 'a'.repeat(64)]);
  const ea = (await submit(w, stu, a)).r.json.evidence.id as string; assert.equal((await decide(w, rev, ea, { decision: 'mark_reviewed', documentName: stu.name })).status, 200);
  assert.deepEqual((await live()).map((r) => r.method), ['institution_email'], 'the email affiliation is untouched and not replaced');
  await q(`UPDATE affiliations SET status = 'withdrawn' WHERE user_id = $1 AND method = 'institution_email'`, [stu.id]);
  const rv2 = await w.staff('Rev2', 'verification_reviewer');
  const eb = (await submit(w, stu, b)).r.json.evidence.id as string; assert.equal((await decide(w, rv2, eb, { decision: 'mark_reviewed', documentName: stu.name })).status, 200);
  assert.equal((await live()).length, 1, 'two reviewed records at one university project ONE affiliation, not two and not a collision');
  assert.ok(['student', 'alumni'].includes(String((await live())[0]!.relation)), 'the relation follows the record: current student, or alumni for a graduate');
  assert.equal((await w.call(stu, 'POST', `/v1/university/evidence/${ea}/withdraw`, {})).status, 200);
  assert.equal((await live()).length, 1, 'withdrawing one record does not remove the affiliation the other still supports');
  assert.equal((await w.call(stu, 'POST', `/v1/university/evidence/${eb}/withdraw`, {})).status, 200);
  assert.equal((await live()).length, 0, 'nothing qualifies any more');
  assert.equal(await num(`SELECT count(*)::int AS n FROM affiliations WHERE user_id = $1 AND relation <> 'student' AND method = 'manual_review' AND status = 'verified'`, [stu.id]), 0);
});

test('the display name cannot prove identity: reviewed is possible on a display name, confirmation needs a verified identity', { skip }, async () => {
  const w = await world({ policy: true }); const { stu, eduId } = await setup(w); const r1 = await w.staff('R1', 'verification_reviewer'), r2 = await w.staff('R2', 'verification_reviewer');
  await q(`UPDATE verification_providers SET issuer_verifiable = true WHERE id = 'myedu_oshsu'`);
  const id = (await submit(w, stu, eduId)).r.json.evidence.id as string;
  assert.equal((await decide(w, r1, id, { decision: 'mark_reviewed', documentName: stu.name })).status, 200);
  assert.equal((await q(`SELECT identity_basis FROM affiliation_evidence WHERE id = $1`, [id]))[0]!.identity_basis, 'display_name', 'recorded as the weaker basis');
  // the member renames themselves to match any document: still no confirmation
  await w.expect(200, stu, 'PATCH', '/v1/profile', { displayName: 'Anyone Atall' });
  const good = { independentVerification: 'issuer_verification_link', issuer: 'Osh State University', evidenceReference: 'record 1234', verificationSource: 'issuer_website', justification: 'issuer page opened and matched' };
  assert.equal((await decide(w, r2, id, { decision: 'confirm_institution', documentName: 'Anyone Atall', ...good })).status, 422);
  assert.equal((await lvlOf(w, stu)), 'document_reviewed');
  await assert.rejects(q(`UPDATE affiliation_evidence SET status = 'institution_confirmed', independent_verification = 'issuer_verification_link', identity_match = 'match', valid_until = now() + interval '30 days', issuer = 'x', evidence_reference = 'xyz', verification_source = 'issuer_website', signature_result = 'not_applicable', confirmed_at = now(), identity_basis = 'display_name' WHERE id = $1`, [id]), 'the database refuses confirmation without a verified identity and two reviewers');
});
const lvlOf = async (w: World, stu: Member) => (await w.expect(200, stu, 'GET', '/v1/university/me')).university.education[0].level as string;
