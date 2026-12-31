// Gate 4–6, Phase 5: repeatable API/DB workload on the REAL app + REAL PostgreSQL (in-process inject: no network, so this is app + DB time).
// Usage: DATABASE_URL=<disposable test db> node scripts/bench-api.ts [members=200] [iterations=200]
// The disposable-database guard runs first; the target is TRUNCATEd by the harness.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { world, q, closeDb } from '../apps/api/tests/pg/trustHarness.ts';

execFileSync(process.execPath, ['database/db-safety-guard.ts'], { stdio: 'inherit' }); // refuses anything not unmistakably disposable
const MEMBERS = Number(process.argv[2] ?? 200), ITER = Number(process.argv[3] ?? 200);
const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]!; };

const w = await world({ policy: true, findable: true });
const me = await w.member('Bench Me'); await w.verifyContact(me);
const people = [];
for (let i = 0; i < MEMBERS; i++) people.push(await w.member(`Bench Person ${String(i).padStart(4, '0')}`, { findable: true, discoverable: true }));
for (let i = 0; i < 20; i++) await w.connect(me, people[i]!);
for (let i = 0; i < 20; i++) await w.connect(people[i]!, people[20 + i]!);
for (let i = 0; i < 10; i++) await w.expect(201, me, 'POST', '/v1/introductions', { connectorId: people[i]!.id, targetId: people[20 + i]!.id, message: `bench ${i}` });
for (const p of people.slice(40, 140)) { await q(`INSERT INTO contact_verifications (user_id, channel, value_hash, verified_at) SELECT id, 'email', encode(sha256(convert_to(email, 'UTF8')), 'hex'), now() FROM users WHERE id = $1 ON CONFLICT DO NOTHING`, [p.id]).catch(() => undefined);
  await w.trust.finding.setSettings(p.id, { byContacts: true }); }
const hashes = people.slice(0, 100).map((p) => sha(p.email.trim().toLowerCase()));

type Op = [string, () => Promise<unknown>];
const ops: Op[] = [
  ['GET /v1/me', () => w.call(me, 'GET', '/v1/me')],
  ['GET /v1/introductions', () => w.call(me, 'GET', '/v1/introductions')],
  ['GET /v1/trust', () => w.call(me, 'GET', '/v1/trust')],
  ['GET /v1/insights/week', () => w.call(me, 'GET', '/v1/insights/week')],
  ['GET /v1/search (2-hop path)', () => w.call(me, 'GET', `/v1/search?targetId=${people[25]!.id}`)],
  ['matchContacts (100 hashes)', () => w.trust.finding.matchContacts(me.id, { emails: hashes, phones: [] })],
];
const out: Record<string, { status: number; p50: number; p95: number; p99: number; max: number }> = {};
for (const [name, run] of ops) {
  const first: any = await run(); const status = first?.status ?? (first?.ok ? 200 : 0);
  for (let i = 0; i < 10; i++) await run(); // warm-up
  const t: number[] = [];
  for (let i = 0; i < ITER; i++) { if (name.startsWith('matchContacts')) await q(`DELETE FROM contact_match_usage`); const s = performance.now(); await run(); t.push(performance.now() - s); }
  out[name] = { status, p50: +pct(t, 50).toFixed(2), p95: +pct(t, 95).toFixed(2), p99: +pct(t, 99).toFixed(2), max: +Math.max(...t).toFixed(2) };
}
console.log(JSON.stringify({ members: MEMBERS + 1, iterations: ITER, node: process.version, pg: (await q('SHOW server_version'))[0]!.server_version, ms: out }, null, 2));
await w.app.close(); await closeDb();
