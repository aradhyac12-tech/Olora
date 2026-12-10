// Phase 4.1: operational key rotation through the real admin routes. Real PostgreSQL, real worker (test-double scanner only decides clean/infected).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { skip, q, num, closeDb, db, world, type Member, type World } from './trustHarness.ts';
import { pdf } from '../universityFixtures.ts';
import { TestScanner, workerFor, TEST_KEY } from './evidenceScanHelper.ts';
import { rotateEvidenceKeys, keyRetirementReport } from '../../src/university/scanWorker.ts';
import { keyringOf, open as openSealed, seal } from '../../src/university/evidence.ts';
import { noopLogger } from '../../src/introductions/logger.ts';
after(closeDb);

const K2 = randomBytes(32), K3 = randomBytes(32); const ring2 = keyringOf(new Map([[1, TEST_KEY], [2, K2]])), ring3 = keyringOf(new Map([[1, TEST_KEY], [2, K2], [3, K3]]));
const OSH = async () => (await q(`SELECT id FROM institutions WHERE name = 'Osh State University'`))[0]!.id as string;

async function upload(w: World) {
  const inst = await OSH(); const facId = (await q(`INSERT INTO institution_faculties (institution_id, name) VALUES ($1,'Faculty of Test') ON CONFLICT (institution_id, lower(btrim(name))) DO UPDATE SET name = excluded.name RETURNING id`, [inst]))[0]!.id as string;
  const stu = await w.member('Rot Student'); const edu = await w.expect(201, stu, 'POST', '/v1/university/education', { institutionId: inst, facultyId: facId, affiliationType: 'current', startYear: 2023 });
  const s = await w.expect(201, stu, 'POST', '/v1/university/sessions', { educationId: edu.education.id, providerId: 'myedu_oshsu' });
  const r = await w.call(stu, 'POST', '/v1/university/evidence', { sessionId: s.session.sessionId, challenge: s.session.challenge, evidenceType: 'student_status_certificate', contentBase64: pdf('', randomBytes(4).toString('hex')).toString('base64'), nameOnDocument: stu.name });
  assert.equal(r.status, 201); return { stu, id: r.json.evidence.id as string };
}
const many = async (w: World, n: number) => { const ids: string[] = []; for (let i = 0; i < n; i++) ids.push((await upload(w)).id); await workerFor(await db() as never, new TestScanner()).runOnce(50); return ids; };
const ver = async (id: string) => Number((await q(`SELECT key_version FROM affiliation_evidence WHERE id = $1`, [id]))[0]!.key_version);
/** The HTTP world seals new uploads under its CURRENT key, so to have files that need rotating, move some back to key version 1 (same plaintext, AAD and hash). */
async function downgrade(id: string) { const x = (await q(`SELECT blob, iv, auth_tag, user_id FROM affiliation_evidence WHERE id = $1`, [id]))[0]!; const aad = `${x.user_id}:${id}`; const sealed = { blob: x.blob as Buffer, iv: x.iv as Buffer, tag: x.auth_tag as Buffer };
  const plain = openSealed(K2, sealed, aad); const f = seal(TEST_KEY, plain, aad);
  await q(`UPDATE affiliation_evidence SET blob = $2, iv = $3, auth_tag = $4, key_version = 1 WHERE id = $1`, [id, f.blob, f.iv, f.tag]); }
const rekey = (w: World, who: Member, body: unknown) => w.call(who, 'POST', '/v1/university/admin/rekey', body);

test('only an administrator can run or inspect rotation; no key material or key input is ever involved; confirmation is required', { skip }, async () => {
  const w = await world({ policy: true, evidenceKeyring: ring2 }); const admin = await w.staff('Adm', 'admin'), rev = await w.staff('Rv', 'verification_reviewer'), user = await w.member('Plain');
  for (const who of [rev, user]) { assert.equal((await rekey(w, who, { confirm: true })).status, 404, 'non-admin: indistinguishable from a missing route'); assert.equal((await w.call(who, 'GET', '/v1/university/admin/keys')).status, 404); }
  assert.equal((await w.call(null, 'POST', '/v1/university/admin/rekey', { confirm: true })).status, 401);
  assert.equal((await rekey(w, admin, {})).status, 400, 'no confirmation, no rotation');
  assert.equal((await rekey(w, admin, { confirm: false })).status, 400);
  for (const extra of [{ key: 'AAAA' }, { keys: '2:AAAA' }, { newKey: 'x' }]) assert.equal((await rekey(w, admin, { confirm: true, ...extra })).status, 400, 'a request can never carry a key');
  assert.equal((await rekey(w, admin, { confirm: true, limit: 100000 })).status, 400, 'the batch size is bounded');
  const ok = await rekey(w, admin, { confirm: true }); assert.equal(ok.status, 200, ok.text); const body = ok.text;
  assert.ok(!body.includes(K2.toString('base64')) && !body.includes(TEST_KEY.toString('base64')) && !/[A-Za-z0-9+/]{43}=/.test(body), 'no key material in any response');
  const ks = await w.call(admin, 'GET', '/v1/university/admin/keys'); assert.equal(ks.status, 200); assert.ok(!/[A-Za-z0-9+/]{43}=/.test(ks.text));
});

test('success: a bounded batch rotates, is audited, proves the new ciphertext, and a second call finishes the rest; zero remaining is a clean no-op', { skip }, async () => {
  const w = await world({ policy: true, evidenceKeyring: ring2 }); const admin = await w.staff('Adm', 'admin'); const ids = await many(w, 5); for (const id of ids) await downgrade(id);
  const r1 = (await rekey(w, admin, { confirm: true, limit: 2 })).json as { result: { rotated: number; failed: number; remaining: number } }; const a = r1.result;
  assert.deepEqual([a.rotated, a.failed], [2, 0]); assert.ok(a.remaining >= 3, `bounded: only 2 per call (remaining ${a.remaining})`);
  const done = (await Promise.all(ids.map(ver))).filter((v) => v === 2).length; assert.equal(done, 2, 'exactly two of ours moved');
  for (let i = 0; i < 10; i++) { const r = (await rekey(w, admin, { confirm: true, limit: 50 })).json as { result: { remaining: number } }; if (r.result.remaining === 0) break; }
  for (const id of ids) { assert.equal(await ver(id), 2); const x = (await q(`SELECT blob, iv, auth_tag, user_id FROM affiliation_evidence WHERE id = $1`, [id]))[0]!; assert.equal(openSealed(K2, { blob: x.blob as Buffer, iv: x.iv as Buffer, tag: x.auth_tag as Buffer }, `${x.user_id}:${id}`).subarray(0, 5).toString(), '%PDF-'); }
  const zero = (await rekey(w, admin, { confirm: true })).json as { result: { rotated: number; failed: number; remaining: number } }; assert.deepEqual([zero.result.rotated, zero.result.failed, zero.result.remaining], [0, 0, 0], 'zero remaining: idempotent no-op');
  assert.ok(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'evidence_rekey_started' AND actor_id = $1`, [admin.id]) >= 3, 'every run is audited with the actor');
  assert.ok(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'evidence_rekey_finished' AND actor_id = $1`, [admin.id]) >= 3);
  assert.equal(await num(`SELECT count(*)::int AS n FROM evidence_access_log WHERE action = 'rekey' AND actor_id = $1 AND evidence_id = ANY($2::uuid[])`, [admin.id, ids]), 5, 'one rekey access-log row per file, carrying the administrator');
  const dl = (await q(`SELECT metadata FROM trust_audit_events WHERE event_type = 'evidence_rekey_finished' ORDER BY id DESC LIMIT 1`))[0]!; assert.ok(!JSON.stringify(dl.metadata).match(/[A-Za-z0-9+/]{40,}/), 'audit metadata holds counts only');
});

test('partial failure: corrupted ciphertext, a wrong key and a missing key version are each recorded by id and code, leave the old ciphertext untouched, and do not stop the healthy files', { skip }, async () => {
  const w = await world({ policy: true }); const [good1, corrupt, wrong, missing, good2] = (await many(w, 5)) as [string, string, string, string, string];
  await q(`UPDATE affiliation_evidence SET blob = set_byte(blob, 10, get_byte(blob, 10) # 255) WHERE id = $1`, [corrupt]);          // flipped byte: GCM tag fails
  await q(`UPDATE affiliation_evidence SET iv = $2 WHERE id = $1`, [wrong, randomBytes(12)]);                                          // does not open under the recorded key
  await q(`UPDATE affiliation_evidence SET key_version = 7 WHERE id = $1`, [missing]);                                                // a version that is not in the keyring
  await q(`UPDATE affiliation_evidence SET key_version = 0 WHERE false`); const before = Object.fromEntries(await Promise.all([corrupt, wrong, missing].map(async (id) => [id, JSON.stringify((await q(`SELECT encode(blob,'hex') AS b, encode(iv,'hex') AS i, key_version FROM affiliation_evidence WHERE id=$1`, [id]))[0])])));
  const ring8 = keyringOf(new Map([[1, TEST_KEY], [8, randomBytes(32)]]));
  const r = await rotateEvidenceKeys(await db() as never, ring8, noopLogger, 50, null);
  assert.equal(r.failed, 3); const codes = Object.fromEntries(r.failures.map((f) => [f.id, f.code]));
  assert.equal(codes[corrupt], 'decrypt_failed'); assert.equal(codes[wrong], 'decrypt_failed'); assert.equal(codes[missing], 'key_version_unavailable');
  for (const id of [corrupt, wrong, missing]) assert.equal(JSON.stringify((await q(`SELECT encode(blob,'hex') AS b, encode(iv,'hex') AS i, key_version FROM affiliation_evidence WHERE id=$1`, [id]))[0]), before[id], 'a failed row is byte-for-byte unchanged');
  assert.equal(await ver(good1), 8); assert.equal(await ver(good2), 8, 'healthy files rotated despite the failures');
  const j = (await q(`SELECT last_status, failed, details FROM job_runs WHERE name = 'evidence_key_rotation'`))[0]!; assert.equal(j.last_status, 'failed'); assert.equal(Number(j.failed), 3);
  const d = j.details as { remaining: number; failures: Array<{ id: string; code: string }> }; assert.equal(d.remaining, 3); assert.equal(d.failures.length, 3, 'the job record names the failed rows');
  // a permanently bad row cannot starve healthy ones: with a batch of 1 and a bad row first, the healthy one still moves
  const w2 = await world({ policy: true }); const [bad, fine] = (await many(w2, 2)) as [string, string]; await q(`UPDATE affiliation_evidence SET blob = set_byte(blob, 10, get_byte(blob, 10) # 255) WHERE id = $1`, [bad]);
  const r2 = await rotateEvidenceKeys(await db() as never, keyringOf(new Map([[1, TEST_KEY], [9, randomBytes(32)]])), noopLogger, 1, null); assert.equal(r2.rotated, 1); assert.equal(await ver(fine), 9);
});

test('concurrent runs never rotate a file twice or lose one (row locks), and a restart after an interrupted run just continues', { skip }, async () => {
  const w = await world({ policy: true }); const ids = await many(w, 6); const pool = await db() as never; const ring = keyringOf(new Map([[1, TEST_KEY], [4, randomBytes(32)]]));
  const runs = await Promise.all([rotateEvidenceKeys(pool, ring, noopLogger, 50), rotateEvidenceKeys(pool, ring, noopLogger, 50), rotateEvidenceKeys(pool, ring, noopLogger, 50)]);
  assert.equal(runs.reduce((a, r) => a + r.rotated, 0) >= 6, true, 'all of ours rotated'); assert.equal(runs.reduce((a, r) => a + r.failed, 0), 0, 'no run failed because of the others');
  for (const id of ids) { assert.equal(await ver(id), 4); assert.equal(await num(`SELECT count(*)::int AS n FROM evidence_access_log WHERE evidence_id = $1 AND action = 'rekey'`, [id]), 1, 'rotated exactly once'); }
  // interruption: a transaction that dies mid-rotation (rollback) leaves the old ciphertext readable; the next run completes it
  const w2 = await world({ policy: true }); const [x] = (await many(w2, 1)) as [string]; const ring5 = keyringOf(new Map([[1, TEST_KEY], [5, randomBytes(32)]])); const orig = (await q(`SELECT encode(blob,'hex') AS b FROM affiliation_evidence WHERE id=$1`, [x]))[0]!.b;
  const cl = await (await db() as unknown as { connect(): Promise<{ query(s: string, p?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>; release(): void }> }).connect();
  try { await cl.query('BEGIN'); await cl.query(`SELECT 1 FROM affiliation_evidence WHERE id = $1 FOR UPDATE`, [x]); const mid = await rotateEvidenceKeys(pool, ring5, noopLogger, 50); assert.equal(mid.rotated + mid.failed, 0, 'a locked row is skipped, not blocked on'); await cl.query('ROLLBACK'); } finally { cl.release(); }
  assert.equal((await q(`SELECT encode(blob,'hex') AS b FROM affiliation_evidence WHERE id=$1`, [x]))[0]!.b, orig, 'interrupted: untouched'); assert.equal(await ver(x), 1);
  const after = await rotateEvidenceKeys(pool, ring5, noopLogger, 50); assert.ok(after.rotated >= 1); assert.equal(await ver(x), 5);
});

test('old-key retirement safety: a version is reported safe to retire only when no stored file needs it, and the current version is never safe', { skip }, async () => {
  const w = await world({ policy: true }); const admin = await w.staff('Adm', 'admin'); const ids = (await many(w, 2)) as [string, string]; const pool = await db() as never;
  const rep1 = await keyRetirementReport(pool, ring2); const v1 = rep1.versions.find((v) => v.version === 1)!; assert.ok(v1.filesNeedingIt >= 2 && !v1.safeToRetire, 'key 1 is still needed');
  assert.equal(rep1.versions.find((v) => v.version === 2)!.safeToRetire, false, 'the current key is never "safe to retire"');
  await rotateEvidenceKeys(pool, ring2, noopLogger, 200); // finish everything in the shared test database
  const rep2 = await keyRetirementReport(pool, ring2); assert.equal(rep2.versions.find((v) => v.version === 1)!.safeToRetire, true, 'after full rotation key 1 may be retired');
  // dropping the key from the environment while files still need it is visible as unknownVersionsInUse
  await q(`UPDATE affiliation_evidence SET key_version = 1 WHERE id = $1`, [ids[0]]); const only2 = keyringOf(new Map([[2, K2]])); const rep3 = await keyRetirementReport(pool, only2); assert.deepEqual(rep3.unknownVersionsInUse, [1], 'files still on a version the environment no longer has');
  const viaApi = await w.call(admin, 'GET', '/v1/university/admin/keys'); assert.equal(viaApi.status, 200); assert.equal((viaApi.json as { result: { currentVersion: number } }).result.currentVersion, 1, 'a deployment with only the legacy single key is version 1');
  void ring3;
});
