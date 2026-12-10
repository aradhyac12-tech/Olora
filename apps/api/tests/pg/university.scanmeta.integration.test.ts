// Phase 4.1: every scanner-owned column is protected by the database, not just scan_status. Real PostgreSQL; the real scan worker (with the test double) for the valid paths.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { skip, q, closeDb, db, world, type Member, type World } from './trustHarness.ts';
import { pdf } from '../universityFixtures.ts';
import { TestScanner, workerFor } from './evidenceScanHelper.ts';

after(closeDb);
type Cl = { query(s: string, p?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>; release(): void };
const OSH = async () => (await q(`SELECT id FROM institutions WHERE name = 'Osh State University'`))[0]!.id as string;
async function upload(w: World) {
  const inst = await OSH();
  const fac = (await q(`INSERT INTO institution_faculties (institution_id, name) VALUES ($1,'Faculty of Test') ON CONFLICT (institution_id, lower(btrim(name))) DO UPDATE SET name = excluded.name RETURNING id`, [inst]))[0]!.id;
  const stu = await w.member('Meta Student');
  const edu = await w.expect(201, stu, 'POST', '/v1/university/education', { institutionId: inst, facultyId: fac, affiliationType: 'current', startYear: 2023 });
  const s = await w.expect(201, stu, 'POST', '/v1/university/sessions', { educationId: edu.education.id, providerId: 'myedu_oshsu' });
  const r = await w.call(stu, 'POST', '/v1/university/evidence', { sessionId: s.session.sessionId, challenge: s.session.challenge, evidenceType: 'student_status_certificate', contentBase64: pdf('', randomBytes(4).toString('hex')).toString('base64'), nameOnDocument: stu.name });
  assert.equal(r.status, 201); return { stu, id: r.json.evidence.id as string };
}
const scan = async (id: string) => (await q(`SELECT scan_status, scan_attempts, scan_engine, scan_engine_version, scan_signature, scan_error_code, scanned_at, scan_lease_until FROM affiliation_evidence WHERE id = $1`, [id]))[0]!;
/** Run SQL as an ordinary application statement (no worker flag) or as the worker. Returns the error message, or null on success. */
async function attempt(sql: string, params: unknown[], asWorker = false): Promise<string | null> {
  const cl = await (await db() as unknown as { connect(): Promise<Cl> }).connect();
  try { await cl.query('BEGIN'); if (asWorker) await cl.query(`SELECT set_config('olora.scan_worker','1',true)`); await cl.query(sql, params); await cl.query('COMMIT'); return null; }
  catch (e) { await cl.query('ROLLBACK').catch(() => undefined); return (e as Error).message; } finally { cl.release(); }
}
const clean = async (w: World, sc = new TestScanner()) => { const u = await upload(w); await workerFor(await db() as never, sc).runOnce(); assert.equal((await scan(u.id)).scan_status, 'clean'); return u; };

test('ordinary updates cannot change ANY scanner-owned column', { skip }, async () => {
  const w = await world({ policy: true }); const { id } = await upload(w);
  const before = JSON.stringify(await scan(id));
  for (const set of [`scan_status = 'clean', scan_engine = 'x', scan_engine_version = '1', scanned_at = now()`, `scan_attempts = 99`, `scan_attempts = 1`, `scan_next_at = now() - interval '1 day'`,
    `scan_lease_until = now() + interval '1 year'`, `scan_engine = 'forged'`, `scan_engine_version = '9.9'`, `scan_signature = 'Forged.Sig'`, `scan_error_code = 'forged'`, `scanned_at = now()`]) {
    const e = await attempt(`UPDATE affiliation_evidence SET ${set} WHERE id = $1`, [id]); assert.ok(e && /scan worker|scan state/i.test(e), `must be refused: ${set} -> ${e}`);
  }
  assert.equal(JSON.stringify(await scan(id)), before, 'nothing changed');
  // unrelated, legitimate columns remain writable by ordinary operations
  assert.equal(await attempt(`UPDATE affiliation_evidence SET retention_hold = true WHERE id = $1`, [id]), null);
});

test('a forged clean state is rejected, with or without the worker flag', { skip }, async () => {
  const w = await world({ policy: true }); const { id } = await upload(w);
  assert.ok(await attempt(`UPDATE affiliation_evidence SET scan_status='clean', scan_engine='x', scan_engine_version='1', scanned_at=now() WHERE id=$1`, [id]), 'ordinary: refused');
  const e = await attempt(`UPDATE affiliation_evidence SET scan_status='clean', scan_engine='x', scan_engine_version='1', scanned_at=now() WHERE id=$1`, [id], true);
  assert.ok(e && /illegal scan transition/.test(e), 'even the worker cannot skip scanning: ' + e);
  assert.equal((await scan(id)).scan_status, 'quarantined');
  // a review outcome is refused for unscanned evidence even for a privileged statement
  const r = await attempt(`UPDATE affiliation_evidence SET status='document_reviewed' WHERE id=$1`, [id]); assert.ok(r && /not scanned clean/.test(r), String(r));
});

test('a forged scanner version / signature / lease / attempts are refused even inside the worker flag', { skip }, async () => {
  const w = await world({ policy: true }); const { id } = await upload(w);
  assert.equal(await attempt(`UPDATE affiliation_evidence SET scan_status='scanning', scan_attempts=1, scan_lease_until=now()+interval '5 minutes' WHERE id=$1`, [id], true), null, 'a valid claim works');
  const cases: Array<[string, RegExp]> = [
    [`scan_status='clean', scan_engine='e', scan_engine_version=NULL, scanned_at=now(), scan_lease_until=NULL`, /clean|engine|version/i],
    [`scan_status='clean', scan_engine='e', scan_engine_version='1', scanned_at=now(), scan_signature='Forged', scan_lease_until=NULL`, /signature/],
    [`scan_attempts = 0`, /scan_attempts/], [`scan_attempts = scan_attempts + 5`, /scan_attempts/],
    [`scan_status='quarantined', scan_lease_until=now()+interval '1 day'`, /lease/],
    [`scan_status='scan_failed', scanned_at=now(), scan_lease_until=NULL`, /scanned_at/]];
  for (const [set, re] of cases) { const e = await attempt(`UPDATE affiliation_evidence SET ${set} WHERE id=$1`, [id], true); assert.ok(e && re.test(e), `${set} -> ${e}`); }
  assert.equal((await scan(id)).scan_status, 'scanning', 'state untouched by all refused attempts');
});

test('a finished scan is frozen: clean and rejected rows cannot be rewritten, even by the worker; a rejected file never becomes reviewable', { skip }, async () => {
  const w = await world({ policy: true }); const ok = await clean(w);
  const bad = await upload(w); const sc = new TestScanner();
  await q(`UPDATE affiliation_evidence SET blob = blob WHERE id = $1`, [bad.id]); // no-op, proves ordinary writes to unrelated columns still work
  // make this one infected: the double flags content containing the EICAR marker, so use a scanner mode instead
  const inf = await upload(w); sc.mode = 'normal'; const infScanner = new TestScanner(); infScanner.scan = async () => { infScanner.calls++; return { kind: 'infected', engine: 'test-double', version: '1.0', signature: 'Eicar-Test-Signature' }; };
  await workerFor(await db() as never, infScanner).runOnce();
  assert.equal((await scan(inf.id)).scan_status, 'rejected'); assert.equal((await scan(inf.id)).scan_signature, 'Eicar-Test-Signature');
  const before = JSON.stringify(await scan(ok.id)), beforeBad = JSON.stringify(await scan(inf.id));
  for (const [id, set] of [[ok.id, `scan_engine_version = '0.0'`], [ok.id, `scanned_at = now()`], [ok.id, `scan_signature = 'x'`], [ok.id, `scan_status = 'quarantined'`], [inf.id, `scan_status = 'clean'`],
    [inf.id, `scan_status = 'quarantined'`], [inf.id, `scan_signature = NULL`], [inf.id, `scan_engine = 'other'`], [inf.id, `scan_attempts = 0`]] as const) {
    for (const asWorker of [false, true]) { const e = await attempt(`UPDATE affiliation_evidence SET ${set} WHERE id=$1`, [id], asWorker); assert.ok(e, `refused (worker=${asWorker}): ${set}`); }
  }
  assert.equal(JSON.stringify(await scan(ok.id)), before); assert.equal(JSON.stringify(await scan(inf.id)), beforeBad);
  const rv = await attempt(`UPDATE affiliation_evidence SET status='document_reviewed' WHERE id=$1`, [inf.id]); assert.ok(rv && /not scanned clean/.test(rv), 'a rejected file cannot be marked reviewed: ' + rv);
});

test('an INSERT cannot smuggle in scan metadata', { skip }, async () => {
  const w = await world({ policy: true }); const { id } = await upload(w);
  const src = (await q(`SELECT * FROM affiliation_evidence WHERE id = $1`, [id]))[0]!; const cols = Object.keys(src).filter((c) => c !== 'id');
  for (const [col, val] of [['scan_status', `'clean'`], ['scan_engine', `'x'`], ['scan_attempts', '3'], ['scan_signature', `'s'`], ['scanned_at', 'now()']] as const) {
    const list = cols.map((c) => (c === col ? val : `src.${c}`)).join(', ');
    const e = await attempt(`INSERT INTO affiliation_evidence (${cols.join(', ')}) SELECT ${list} FROM affiliation_evidence src WHERE src.id = $1`, [id], true); assert.ok(e, `insert with ${col} refused: ${e}`);
  }
});

test('the real worker still completes every valid transition, and review works after a genuine clean scan', { skip }, async () => {
  const w = await world({ policy: true }); const rev = await w.staff('Rev Meta', 'verification_reviewer'); const sc = new TestScanner();
  const u = await upload(w); const res = await workerFor(await db() as never, sc).runOnce(); assert.ok(res.claimed >= 1);
  const s = await scan(u.id); assert.equal(s.scan_status, 'clean'); assert.equal(s.scan_attempts, 1); assert.equal(s.scan_lease_until, null); assert.ok(s.scan_engine_version && s.scanned_at);
  assert.equal((await w.call(rev, 'GET', `/v1/university/review/cases/${u.id}`)).status, 200, 'reviewer can open a clean case');
  const d = await w.call(rev, 'POST', `/v1/university/review/cases/${u.id}/decision`, { decision: 'mark_reviewed', documentName: 'Meta Student' }); assert.equal(d.status, 200, d.text);
  // retry path (timeout -> quarantined with backoff, attempts kept), then failure after a permanent error, then operator re-queue (attempts reset)
  const t = await upload(w); const slow = new TestScanner(); slow.mode = 'timeout'; await workerFor(await db() as never, slow).runOnce();
  const ts = await scan(t.id); assert.equal(ts.scan_status, 'quarantined'); assert.equal(ts.scan_attempts, 1); assert.equal(ts.scan_error_code, 'scan_timeout');
  const p = await upload(w); const perm = new TestScanner(); perm.mode = 'permanent'; await workerFor(await db() as never, perm).runOnce();
  assert.equal((await scan(p.id)).scan_status, 'scan_failed');
  assert.equal(await workerFor(await db() as never, sc).requeueFailed(p.id), true, 'operator re-queue is a legal transition');
  const ps = await scan(p.id); assert.equal(ps.scan_status, 'quarantined'); assert.equal(ps.scan_attempts, 0);
});

test('admin re-queue is the one way back from scan_failed: admin only, audited, resets attempts, never clean', { skip }, async () => {
  const w = await world({ policy: true }); const admin = await w.staff('Adm Rq', 'admin'), rev = await w.staff('Rev Rq', 'verification_reviewer'); const p = await upload(w);
  const perm = new TestScanner(); perm.mode = 'permanent'; await workerFor(await db() as never, perm).runOnce(); assert.equal((await scan(p.id)).scan_status, 'scan_failed');
  assert.equal((await w.call(rev, 'POST', `/v1/university/admin/evidence/${p.id}/requeue-scan`, {})).status, 404, 'reviewers cannot');
  assert.equal((await w.call(p.stu, 'POST', `/v1/university/admin/evidence/${p.id}/requeue-scan`, {})).status, 404, 'the owner cannot');
  assert.equal((await w.call(admin, 'POST', `/v1/university/admin/evidence/${p.id}/requeue-scan`, {})).status, 200);
  const s = await scan(p.id); assert.equal(s.scan_status, 'quarantined'); assert.equal(s.scan_attempts, 0); assert.equal(s.scan_status === 'quarantined', true);
  assert.equal((await w.call(admin, 'POST', `/v1/university/admin/evidence/${p.id}/requeue-scan`, {})).status, 409, 'not failed any more: refused');
  assert.equal((await q(`SELECT 1 FROM trust_audit_events WHERE event_type = 'evidence_scan_requeued' AND actor_id = $1 AND subject_id = $2`, [admin.id, p.id])).length, 1);
  await workerFor(await db() as never, new TestScanner()).runOnce(); assert.equal((await scan(p.id)).scan_status, 'clean', 'only a genuine scan clears it afterwards');
});
