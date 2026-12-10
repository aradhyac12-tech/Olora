// Phase 4.1: start-up detection of a missing / partial / disabled Phase 4 schema, against the real database (objects are dropped and restored inside one transaction that is rolled back).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, closeDb, db } from './trustHarness.ts';
import { checkPhase4Schema, makeSchemaReporter, type Q } from '../../src/server/phase4Schema.ts';
after(closeDb);
type Cl = Q & { release(): void };
async function inTx(fn: (c: Q) => Promise<void>) {
  const cl = await (await db() as unknown as { connect(): Promise<Cl> }).connect();
  try { await cl.query('BEGIN'); await fn(cl); } finally { await cl.query('ROLLBACK'); cl.release(); }
}
const objs = (s: { missing: Array<{ object: string }> }) => s.missing.map((m) => m.object);

test('a fully migrated database is ok', { skip }, async () => { const s = await checkPhase4Schema(await db() as never); assert.deepEqual(s.missing, []); assert.equal(s.ok, true); });

test('each missing object is named precisely, with the migration that provides it', { skip }, async () => {
  await inTx(async (c) => { await c.query(`ALTER TABLE affiliation_evidence DROP COLUMN scan_signature`); const s = await checkPhase4Schema(c); assert.deepEqual(objs(s), ['affiliation_evidence.scan_signature']); assert.equal(s.missing[0]!.migration, '0044_evidence_scan_lifecycle'); });
  await inTx(async (c) => { await c.query(`DROP TABLE job_runs`); assert.deepEqual(objs(await checkPhase4Schema(c)), ['table job_runs']); });
  await inTx(async (c) => { await c.query(`DROP TABLE evidence_scan_events`); assert.deepEqual(objs(await checkPhase4Schema(c)), ['table evidence_scan_events']); });
  await inTx(async (c) => { await c.query(`DROP TRIGGER evidence_scan_guard ON affiliation_evidence`); assert.deepEqual(objs(await checkPhase4Schema(c)), ['trigger evidence_scan_guard on affiliation_evidence']); });
  await inTx(async (c) => { await c.query(`ALTER TABLE affiliation_evidence DISABLE TRIGGER evidence_scan_guard`); assert.deepEqual(objs(await checkPhase4Schema(c)), ['trigger evidence_scan_guard is DISABLED']); });
  await inTx(async (c) => { await c.query(`DROP TRIGGER evidence_scan_guard ON affiliation_evidence`); await c.query(`DROP FUNCTION wcim_evidence_scan_guard()`); const o = objs(await checkPhase4Schema(c)); assert.ok(o.includes('function wcim_evidence_scan_guard') && o.includes('trigger evidence_scan_guard on affiliation_evidence'), o.join()); });
});

test('a database with 0044 but not 0045 is reported as needing 0045', { skip }, async () => {
  await inTx(async (c) => {
    await c.query(`CREATE OR REPLACE FUNCTION wcim_evidence_scan_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`);
    const s = await checkPhase4Schema(c); assert.equal(s.ok, false); assert.equal(s.missing.length, 1); assert.equal(s.missing[0]!.migration, '0045_evidence_scan_metadata_guard');
  });
});

test('the reporter logs once per distinct problem, repeats only hourly, and confirms recovery once', async () => {
  const lines: string[] = []; let t = 0; const log = { error: (m: string) => lines.push('E:' + m), warn: (m: string) => lines.push('W:' + m), info: (m: string) => lines.push('I:' + m) };
  const rep = makeSchemaReporter(log, 3_600_000, () => t); const bad = { ok: false, missing: [{ migration: '0044_evidence_scan_lifecycle', object: 'table job_runs' }] };
  for (let i = 0; i < 50; i++) { rep(bad); t += 10 * 60_000 * 0; } assert.equal(lines.length, 1, 'no flood within the same instant');
  t += 30 * 60_000; rep(bad); assert.equal(lines.length, 1, 'still quiet after 30 minutes');
  t += 31 * 60_000; rep(bad); assert.equal(lines.length, 2, 'one reminder after an hour');
  rep({ ok: false, missing: [...bad.missing, { migration: '0045_evidence_scan_metadata_guard', object: 'x' }] }); assert.equal(lines.length, 3, 'a changed set is logged immediately');
  rep({ ok: true, missing: [] }); rep({ ok: true, missing: [] }); assert.deepEqual(lines.slice(3), ['I:db.phase4_schema_ok'], 'recovery is logged once');
});
