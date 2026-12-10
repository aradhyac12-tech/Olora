// Phase 4: evidence quarantine and scan lifecycle, fail-closed behaviour, retention, key rotation and job observability. Real routes, real PostgreSQL, the real scan worker.
// The scanner here is a deterministic TEST DOUBLE (evidenceScanHelper.ts). It exercises the product's state machine; it does not prove any real malware engine (see docs/PHASE4_UNIVERSITY_EVIDENCE_SECURITY.md).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { skip, q, num, closeDb, db, world, type Member, type World } from './trustHarness.ts';
import { pdf } from '../universityFixtures.ts';
import { TestScanner, workerFor, TEST_KEY } from './evidenceScanHelper.ts';
import { rotateEvidenceKeys } from '../../src/university/scanWorker.ts';
import { keyringOf, open as openSealed } from '../../src/university/evidence.ts';
import { noopLogger } from '../../src/introductions/logger.ts';

after(closeDb);
const OSH = async () => (await q(`SELECT id FROM institutions WHERE name = 'Osh State University'`))[0]!.id as string;
async function upload(w: World, content?: string) {
  const inst = await OSH();
  const fac = (await q(`INSERT INTO institution_faculties (institution_id, name) VALUES ($1,'Faculty of Test') ON CONFLICT (institution_id, lower(btrim(name))) DO UPDATE SET name = excluded.name RETURNING id`, [inst]))[0]!.id;
  const stu = await w.member('Aida Sadykova');
  const edu = await w.expect(201, stu, 'POST', '/v1/university/education', { institutionId: inst, facultyId: fac, affiliationType: 'current', startYear: 2023 });
  const s = await w.expect(201, stu, 'POST', '/v1/university/sessions', { educationId: edu.education.id, providerId: 'myedu_oshsu' });
  const r = await w.call(stu, 'POST', '/v1/university/evidence', { sessionId: s.session.sessionId, challenge: s.session.challenge, evidenceType: 'student_status_certificate', contentBase64: content ?? pdf('', randomBytes(4).toString('hex')).toString('base64'), nameOnDocument: stu.name });
  assert.equal(r.status, 201, JSON.stringify(r.json)); return { stu, id: r.json.evidence.id as string };
}
const row = async (id: string) => (await q(`SELECT scan_status, scan_attempts, scan_engine, scan_error_code, status, blob IS NOT NULL AS has_blob, key_version, reason_code FROM affiliation_evidence WHERE id = $1`, [id]))[0]!;
const grantReq = (w: World, rev: Member, id: string) => w.call(rev, 'POST', `/v1/university/review/cases/${id}/grant`, {});

test('every upload is quarantined; reviewers can neither see, grant, download nor decide it until a real scanner clears it', { skip }, async () => {
  const w = await world({ policy: true }); const rev = await w.staff('Rev', 'verification_reviewer'); const { id } = await upload(w);
  const r = await row(id); assert.equal(r.scan_status, 'quarantined'); assert.equal(r.scan_engine, null);
  assert.equal((await w.expect(200, rev, 'GET', '/v1/university/review/cases')).queue.cases.length, 0, 'not in the review queue');
  assert.equal((await w.call(rev, 'GET', `/v1/university/review/cases/${id}`)).status, 404, 'not even openable: indistinguishable from "no such case"');
  assert.equal((await grantReq(w, rev, id)).status, 404, 'no grant for unscanned evidence');
  assert.equal((await w.call(rev, 'POST', `/v1/university/review/cases/${id}/decision`, { decision: 'mark_reviewed', documentName: 'Aida Sadykova' })).status, 404, 'no decision either');
  assert.equal(await num(`SELECT count(*)::int AS n FROM evidence_download_grants`), 0);
});

test('fail closed: with no scanner available nothing is claimed or cleared, and the job reports the outage', { skip }, async () => {
  const w = await world({ policy: true }); const { id } = await upload(w);
  const sc = new TestScanner(); sc.up = false; const res = await workerFor(await db() as never, sc).runOnce();
  assert.equal(res.scannerAvailable, false); assert.equal(res.claimed, 0); assert.equal(sc.calls, 0);
  assert.equal((await row(id)).scan_status, 'quarantined');
  const j = (await q(`SELECT last_status, last_error_code, details FROM job_runs WHERE name = 'evidence_scan'`))[0]!; assert.equal(j.last_status, 'failed'); assert.equal(j.last_error_code, 'scanner_unreachable'); assert.equal((j.details as Record<string, unknown>).scannerAvailable, false);
  const none = await workerFor(await db() as never, new TestScanner(), null).runOnce(); assert.equal(none.claimed, 0, 'no evidence key: also closed');
});

test('clean path: quarantined -> scanning -> clean is audited, records engine and version, then review proceeds; a repeat scan changes nothing', { skip }, async () => {
  const w = await world({ policy: true }); const rev = await w.staff('Rev', 'verification_reviewer'); const { id, stu } = await upload(w); const sc = new TestScanner();
  const a = await workerFor(await db() as never, sc).runOnce(); assert.deepEqual([a.claimed, a.clean], [1, 1]);
  const r = await row(id); assert.equal(r.scan_status, 'clean'); assert.equal(r.scan_engine, 'test-double');
  assert.deepEqual((await q(`SELECT from_status, to_status FROM evidence_scan_events WHERE evidence_id = $1 ORDER BY id`, [id])).map((e) => `${e.from_status}>${e.to_status}`), ['quarantined>scanning', 'scanning>clean']);
  const again = await workerFor(await db() as never, sc).runOnce(); assert.equal(again.claimed, 0, 'a repeated scan run does not re-scan or duplicate transitions'); assert.equal(await num(`SELECT count(*)::int AS n FROM evidence_scan_events WHERE evidence_id = '${id}'`), 2);
  const worker = workerFor(await db() as never, sc); assert.equal(await worker.complete(id, 1, { kind: 'clean', engine: 'x', version: '1' }), 'skipped', 'completing a finished scan is a no-op');
  assert.equal((await w.expect(200, rev, 'GET', '/v1/university/review/cases')).queue.cases.length, 1);
  const g = (await w.expect(200, rev, 'POST', `/v1/university/review/cases/${id}/grant`, {})).access.grant; assert.equal((await w.expect(200, rev, 'POST', `/v1/university/review/cases/${id}/file`, { grant: g })).file.mime, 'application/pdf');
  assert.equal((await w.call(rev, 'POST', `/v1/university/review/cases/${id}/file`, { grant: g })).status, 410, 'single use still holds'); void stu;
});

test('infected: rejected, content destroyed, grants revoked, never reachable through any endpoint; the owner sees a rejection', { skip }, async () => {
  const w = await world({ policy: true }); const rev = await w.staff('Rev', 'verification_reviewer');
  const bad = await upload(w, pdf('EICAR-STANDARD-ANTIVIRUS-TEST-FILE', randomBytes(3).toString('hex')).toString('base64'));
  await q(`INSERT INTO evidence_download_grants (grant_hash, evidence_id, actor_id, expires_at) VALUES ($1,$2,$3, now() + interval '1 minute')`, [randomBytes(32), bad.id, rev.id]);
  const res = await workerFor(await db() as never, new TestScanner()).runOnce(); assert.equal(res.rejected, 1);
  const r = await row(bad.id); assert.deepEqual([r.scan_status, r.status, r.has_blob, r.reason_code], ['rejected', 'rejected', false, 'malware_detected']);
  assert.equal(await num(`SELECT count(*)::int AS n FROM evidence_download_grants WHERE used_at IS NULL`), 0, 'outstanding grants revoked');
  assert.equal((await grantReq(w, rev, bad.id)).status, 404); assert.equal((await w.call(rev, 'GET', `/v1/university/review/cases/${bad.id}`)).status, 404);
  assert.equal((await w.call(rev, 'POST', `/v1/university/review/cases/${bad.id}/file`, { grant: 'A'.repeat(43) })).status, 410);
  await assert.rejects(q(`UPDATE affiliation_evidence SET scan_status = 'clean' WHERE id = $1`, [bad.id]), /only the scan worker/, 'cannot be cleared by anyone');
  assert.equal(await num(`SELECT count(*)::int AS n FROM evidence_scan_events WHERE evidence_id = '${bad.id}' AND to_status = 'rejected'`), 1);
});

test('scanner errors: a timeout retries with backoff and never clears; a permanent error or too many attempts ends in scan_failed; an operator can re-queue', { skip }, async () => {
  const w = await world({ policy: true }); const { id } = await upload(w); const sc = new TestScanner(); const wk = workerFor(await db() as never, sc);
  sc.mode = 'timeout'; const a = await wk.runOnce(); assert.equal(a.retried, 1);
  let r = await row(id); assert.deepEqual([r.scan_status, r.scan_attempts, r.scan_error_code], ['quarantined', 1, 'scan_timeout']);
  assert.equal((await wk.runOnce()).claimed, 0, 'backoff: not claimed again immediately');
  { const cl = await (await db() as unknown as { connect(): Promise<{ query(s: string, p?: unknown[]): Promise<unknown>; release(): void }> }).connect(); try { await cl.query('BEGIN'); await cl.query(`SELECT set_config('olora.scan_worker','1',true)`); await cl.query(`UPDATE affiliation_evidence SET scan_next_at = now() - interval '1 second' WHERE id = $1`, [id]); await cl.query('COMMIT'); } finally { cl.release(); } } sc.mode = 'permanent'; // backoff is scanner-owned state: only the worker may move it (Phase 4.1)
  assert.equal((await wk.runOnce()).failed, 1); r = await row(id); assert.deepEqual([r.scan_status, r.scan_error_code], ['scan_failed', 'file_too_large']);
  const rev = await w.staff('Rev', 'verification_reviewer'); assert.equal((await grantReq(w, rev, id)).status, 404, 'scan_failed is not clean');
  assert.equal(await wk.requeueFailed(id), true); assert.equal((await row(id)).scan_status, 'quarantined'); sc.mode = 'normal'; assert.equal((await wk.runOnce()).clean, 1);
  // a worker that died mid-scan: the lease expires and the row returns to the queue and completes
  const w2 = await world({ policy: true }); const b = await upload(w2); const cl = await (await db() as unknown as { connect(): Promise<{ query(s: string, p?: unknown[]): Promise<unknown>; release(): void }> }).connect();
  try { await cl.query('BEGIN'); await cl.query(`SELECT set_config('olora.scan_worker','1',true)`); await cl.query(`UPDATE affiliation_evidence SET scan_status = 'scanning', scan_attempts = 1, scan_lease_until = now() - interval '1 minute' WHERE id = $1`, [b.id]); await cl.query('COMMIT'); } finally { cl.release(); }
  const rec = await workerFor(await db() as never, sc).runOnce(); assert.equal(rec.clean, 1); assert.equal((await row(b.id)).scan_status, 'clean');
  assert.ok((await q(`SELECT detail FROM evidence_scan_events WHERE evidence_id = $1`, [b.id])).some((e) => e.detail === 'lease_expired'), 'the recovery is audited');
});

test('the database itself refuses: unscanned review outcomes, illegal transitions, non-worker changes, a clean row without an engine, a non-quarantined insert', { skip }, async () => {
  const w = await world({ policy: true }); const { id } = await upload(w);
  await assert.rejects(q(`UPDATE affiliation_evidence SET scan_status = 'clean', scan_engine = 'x', scan_engine_version = '1', scanned_at = now() WHERE id = $1`, [id]), /only the scan worker/);
  await assert.rejects(q(`UPDATE affiliation_evidence SET status = 'document_reviewed', identity_match = 'match', decided_at = now(), reviewer_id = $2 WHERE id = $1`, [id, (await w.staff('R', 'verification_reviewer')).id]), /not scanned clean/);
  const c = await db(); const cl = await (c as unknown as { connect(): Promise<{ query(s: string, p?: unknown[]): Promise<unknown>; release(): void }> }).connect();
  try {
    await cl.query('BEGIN'); await cl.query(`SELECT set_config('olora.scan_worker','1',true)`);
    await assert.rejects(cl.query(`UPDATE affiliation_evidence SET scan_status = 'clean', scan_engine = 'x', scan_engine_version = '1', scanned_at = now() WHERE id = $1`, [id]), /illegal scan transition quarantined -> clean/);
    await cl.query('ROLLBACK'); await cl.query('BEGIN'); await cl.query(`SELECT set_config('olora.scan_worker','1',true)`);
    await cl.query(`UPDATE affiliation_evidence SET scan_status = 'scanning' WHERE id = $1`, [id]);
    await assert.rejects(cl.query(`UPDATE affiliation_evidence SET scan_status = 'clean' WHERE id = $1`, [id]), /evidence_clean_needs_engine|check constraint|must record engine/);
  } finally { await cl.query('ROLLBACK'); cl.release(); }
});

test('retention: expired content is destroyed idempotently, grants revoked, holds and open appeals are respected, and the run is observable', { skip }, async () => {
  const w = await world({ policy: true }); const rev = await w.staff('Rev', 'verification_reviewer'); const a = await upload(w); const b = await upload(w); const c = await upload(w);
  await workerFor(await db() as never, new TestScanner()).runOnce(10);
  for (const x of [a, b, c]) await q(`UPDATE affiliation_evidence SET status = 'rejected', retention_until = now() - interval '1 day' WHERE id = $1`, [x.id]);
  await q(`UPDATE affiliation_evidence SET retention_hold = true WHERE id = $1`, [b.id]);
  await q(`INSERT INTO verification_appeals (evidence_id, user_id, note, status) VALUES ($1,$2,'please look again','open')`, [c.id, c.stu.id]);
  await q(`INSERT INTO evidence_download_grants (grant_hash, evidence_id, actor_id, expires_at) VALUES ($1,$2,$3, now() + interval '1 minute')`, [randomBytes(32), a.id, rev.id]);
  const svc = (await import('../../src/university/service.ts')).UniversityService; const uni = new svc(await db() as never, { evidenceKey: TEST_KEY });
  const r1 = await uni.sweep(); assert.ok(r1.ok && r1.value.purged === 1, JSON.stringify(r1));
  assert.deepEqual([(await row(a.id)).has_blob, (await row(b.id)).has_blob, (await row(c.id)).has_blob], [false, true, true], 'purged / on hold / appeal open');
  assert.equal(await num(`SELECT count(*)::int AS n FROM evidence_download_grants WHERE evidence_id = '${a.id}' AND used_at IS NULL`), 0);
  assert.equal(await num(`SELECT count(*)::int AS n FROM evidence_access_log WHERE evidence_id = '${a.id}' AND action = 'purge'`), 1);
  const r2 = await uni.sweep(); assert.ok(r2.ok && r2.value.purged === 0, 'idempotent'); assert.equal(await num(`SELECT count(*)::int AS n FROM evidence_access_log WHERE evidence_id = '${a.id}' AND action = 'purge'`), 1);
  const j = (await q(`SELECT last_status, last_success_at IS NOT NULL AS ok FROM job_runs WHERE name = 'university_retention'`))[0]!; assert.deepEqual([j.last_status, j.ok], ['ok', true]);
});

test('key rotation: evidence re-encrypted under a new key version is verified, restartable and idempotent, and stays downloadable; an unavailable old key fails safely', { skip }, async () => {
  const w = await world({ policy: true }); const rev = await w.staff('Rev', 'verification_reviewer'); const a = await upload(w); await workerFor(await db() as never, new TestScanner()).runOnce(10);
  const k2 = randomBytes(32), ring = keyringOf(new Map([[1, TEST_KEY], [2, k2]]));
  const before = (await q(`SELECT blob, iv, auth_tag, user_id FROM affiliation_evidence WHERE id = $1`, [a.id]))[0]!;
  const r1 = await rotateEvidenceKeys(await db() as never, ring, noopLogger); assert.deepEqual([r1.rotated, r1.failed, r1.remaining], [1, 0, 0]);
  const after1 = (await q(`SELECT blob, iv, auth_tag, user_id, key_version FROM affiliation_evidence WHERE id = $1`, [a.id]))[0]!; assert.equal(after1.key_version, 2); assert.ok(!Buffer.from(before.blob as Buffer).equals(Buffer.from(after1.blob as Buffer)));
  assert.equal(openSealed(k2, { blob: after1.blob as Buffer, iv: after1.iv as Buffer, tag: after1.auth_tag as Buffer }, `${after1.user_id}:${a.id}`).subarray(0, 5).toString(), '%PDF-', 'the new ciphertext really opens under the new key');
  const r2 = await rotateEvidenceKeys(await db() as never, ring, noopLogger); assert.deepEqual([r2.rotated, r2.remaining], [0, 0], 'idempotent');
  const svc = (await import('../../src/university/service.ts')).UniversityService; const uni = new svc(await db() as never, { evidenceKey: k2, keyring: ring });
  const g = await uni.grant(rev.id, a.id); assert.ok(g.ok); const f = await uni.download(rev.id, a.id, (g as { value: { grant: string } }).value.grant); assert.ok(f.ok, 'downloadable after rotation');
  // a row on version 1 whose key is gone from the ring fails safely and is left untouched
  const b = await upload(w); await workerFor(await db() as never, new TestScanner()).runOnce(10);
  const only2 = keyringOf(new Map([[2, k2]])); const r3 = await rotateEvidenceKeys(await db() as never, only2, noopLogger); assert.equal(r3.failed, 1); assert.equal((await row(b.id)).key_version, 1);
  const j = (await q(`SELECT last_status, details FROM job_runs WHERE name = 'evidence_key_rotation'`))[0]!; assert.equal(j.last_status, 'failed'); assert.equal((j.details as Record<string, unknown>).remaining, 1);
});

test('operations view: administrators see job freshness, scanner state, quarantine backlog and key versions (counts only); everyone else gets 404', { skip }, async () => {
  const w = await world({ policy: true }); const admin = await w.staff('Boss', 'admin'); const nobody = await w.member('Nobody'); await upload(w);
  assert.equal((await w.call(nobody, 'GET', '/v1/university/admin/jobs')).status, 404);
  const j = (await w.expect(200, admin, 'GET', '/v1/university/admin/jobs')).jobs; assert.equal(j.quarantine.quarantined, 1); assert.equal(j.keyVersions[0].version, 1);
  assert.ok(!JSON.stringify(j).includes('@'), 'no personal data');
});
