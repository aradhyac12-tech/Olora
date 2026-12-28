// What the app reports by itself: kept without a sign-in, grouped, told to administrators once, and closed again.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { skip, q, num, closeDb, world } from './trustHarness.ts';
import { runRetention } from '../../src/growth/retention.ts';
after(closeDb);
const rep = (o: object = {}) => ({ kind: 'error', name: 'TypeError', message: 'x is undefined', stack: 'TypeError: x\n at draw (https://heyolora.com/app.js:10:2)', place: 'home', trail: ['opened', 'home > tab'], at: new Date().toISOString(), phone: { where: 'App', web: '1.0-a', model: 'SM-S928B' }, ...o }), sql = (f: string) => readFileSync(new URL(`../../../../database/migrations/${f}`, import.meta.url), 'utf8');

test('problems: signed in or not, grouped, cleaned, told once, fixed, and back only in a newer version', { skip }, async () => {
  const w = await world({ policy: true }), boss = await w.staff('Ada Admin', 'admin'), a = await w.member('Ann Member'), told = () => num(`SELECT count(*)::int AS n FROM notification_outbox WHERE event_type = 'app_problem' AND recipient_user_id = $1`, [boss.id]), send = async (m: typeof a | null, ...r: object[]) => { await q('TRUNCATE rate_limit_buckets'); return w.expect(201, m, 'POST', '/v1/app/problems', { reports: r }); }, list = async () => (await w.expect(200, boss, 'GET', '/v1/admin/problems')).problems;
  await q('TRUNCATE app_problems CASCADE');
  await send(null, rep({ kind: 'crash', name: 'The app crashed', message: 'for ann@example.test' })); await send(a, rep()); await send(a, rep({ times: 4, stack: 'TypeError: x\n at draw (https://heyolora.com/app.js:77:1)' }));
  let p = await list(); assert.equal(p.ready, true); assert.equal(p.open.length, 2); assert.deepEqual([p.open[0].kind, p.open[0].people, p.open[0].reports[0].signedIn], ['crash', 0, false]); assert.deepEqual([p.open[1].total, p.open[1].people, p.open[1].reports.length], [5, 1, 2]); assert.equal(await told(), 2, 'once for each problem');
  assert.ok(!JSON.stringify([p, await q('SELECT * FROM app_problems'), await q('SELECT details FROM app_problem_reports')]).includes('ann@example')); assert.ok(p.server.length >= 6 && p.server.every((s: { say: string }) => !/KEY=|postgres:/.test(s.say)));
  // only administrators
  assert.equal((await w.call(a, 'GET', '/v1/admin/problems')).status, 404); assert.equal((await w.call(a, 'POST', `/v1/admin/problems/${p.open[1].id}/fixed`, {})).status, 404); assert.equal((await w.call(null, 'GET', '/v1/admin/problems')).status, 401);
  // fixed: the old version may go on reporting it; a newer one opens it again and tells
  await w.expect(200, boss, 'POST', `/v1/admin/problems/${p.open[1].id}/fixed`, {}); await send(a, rep()); assert.equal((await list()).open.length, 1); assert.equal(await told(), 2);
  await q(`UPDATE notification_outbox SET pushed_at = now()`); await send(a, rep({ phone: { web: '1.1-b' } })); p = await list(); assert.equal(p.open.length, 2); assert.equal(await told(), 3);
  // a server error waits until it happened three times
  const s = rep({ kind: 'server', name: 'Server error 500', message: 'GET /v1/home', stack: '' }); await send(a, s); await send(a, s); assert.equal(await told(), 3); await send(a, s); assert.equal(await told(), 4);
  // wrong input, floods and size
  assert.equal((await w.call(null, 'POST', '/v1/app/problems', { reports: [rep({ kind: 'other' })] })).status, 400); assert.equal((await w.call(null, 'POST', '/v1/app/problems', { reports: Array(6).fill(rep()) })).status, 400); assert.equal((await w.call(null, 'POST', '/v1/app/problems', { reports: [rep({ secret: 1 })] })).status, 400);
  await q('TRUNCATE rate_limit_buckets'); let last = 201; for (let i = 0; i < 62; i++) last = (await w.call(null, 'POST', '/v1/app/problems', { reports: [rep({ message: 'flood' })] })).status; assert.equal(last, 429);
  assert.ok(await num(`SELECT max(n)::int AS n FROM (SELECT count(*) AS n FROM app_problem_reports GROUP BY problem_id) x`) <= 30); assert.ok(await num(`SELECT count(*)::int AS n FROM app_problems WHERE told_at > now() - interval '1 hour'`) <= 6);
  // an account that is deleted takes its reports with it; old ones go by themselves
  await q('DELETE FROM users WHERE id = $1', [a.id]); assert.equal(await num('SELECT count(*)::int AS n FROM app_problem_reports WHERE user_id IS NOT NULL'), 0); await q(`UPDATE app_problems SET last_at = now() - interval '91 days'`); await runRetention(w.p as never); assert.equal(await num('SELECT count(*)::int AS n FROM app_problems'), 0);
});
test('problems: before migration 0066 the phone is told to keep its report, and the file can run twice', { skip }, async () => {
  const w = await world({ policy: true }), boss = await w.staff('Ada Admin', 'admin'); await q(sql('0066_app_problems.down.sql'));
  try { assert.equal((await w.call(null, 'POST', '/v1/app/problems', { reports: [rep()] })).status, 503); const p = (await w.expect(200, boss, 'GET', '/v1/admin/problems')).problems; assert.deepEqual([p.ready, p.open], [false, []]); await runRetention(w.p as never); }
  finally { await q(sql('0066_app_problems.sql')); } await q(sql('0066_app_problems.sql')); await w.expect(201, null, 'POST', '/v1/app/problems', { reports: [rep()] });
});
