// App releases: only administrators upload; the file must really be in storage; build numbers only go up; apps can read the newest.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { skip, q, closeDb, world } from './trustHarness.ts';
import { Country } from '../support/chipMaker.ts';
import { makeApk, signApk } from '../support/apkMaker.mjs';
import { AppReleaseService } from '../../src/admin/appRelease.ts';

after(closeDb);
const STORE = { url: 'https://proj.supabase.co', serviceKey: 'service-key-value', bucket: 'apk' };
const make = (w: Awaited<ReturnType<typeof world>>, inStorage: number | null) => {
  const calls: string[] = [];
  const http = async (url: string, init?: { method?: string; headers?: Record<string, string> }) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.includes('/object/upload/sign/')) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ url: '/object/upload/sign/apk/olora-5.apk?token=abc' }) };
    if (url.includes('/object/public/')) return { ok: inStorage !== null, status: inStorage !== null ? 200 : 404, headers: { get: (n: string) => (n === 'content-length' && inStorage !== null ? String(inStorage) : null) }, json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) };
  };
  return { svc: new AppReleaseService(w.p as never, STORE, undefined, http as never), calls };
};

test('app releases: an administrator gets an upload link and publishes; others see nothing', { skip }, async () => {
  const w = await world({ policy: true }); const admin = await w.staff('Ada', 'admin'), plain = await w.member('Pat');
  const { svc, calls } = make(w, 6_400_000);
  assert.equal((await svc.ticket(plain.id, 5)).ok, false, 'a member is told nothing exists');
  assert.equal((await svc.publish(plain.id, { build: 5, version: '1.2.0', notes: '' })).ok, false);
  const t = await svc.ticket(admin.id, 5);
  assert.ok(t.ok && t.value.uploadUrl === 'https://proj.supabase.co/storage/v1/object/upload/sign/apk/olora-5.apk?token=abc' && t.value.path === 'olora-5.apk');
  assert.ok(calls.some((c) => c.startsWith('POST') && c.endsWith('/storage/v1/bucket')), 'the bucket is made if missing');
  const p = await svc.publish(admin.id, { build: 5, version: '1.2.0', notes: ' Faster start ' });
  assert.ok(p.ok && p.value.build === 5 && p.value.sizeBytes === 6_400_000 && p.value.notes === 'Faster start' && p.value.url.endsWith('/object/public/apk/olora-5.apk'));
  assert.equal(((await q(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'app_release_published'`))[0] as { n: number }).n, 1, 'the publish is in the audit log');
  const latest = await svc.latest(); assert.ok(latest.ok && latest.value.release?.version === '1.2.0');
  assert.equal((await svc.list(plain.id)).ok, false);
  const l = await svc.list(admin.id); assert.ok(l.ok && l.value.enabled && l.value.releases.length === 1);
});

test('app releases: an older or repeated build is refused, a missing or tiny file is not published, uploading can be off', { skip }, async () => {
  const w = await world({ policy: true }); const admin = await w.staff('Ada', 'admin');
  const ok = make(w, 6_400_000).svc;
  assert.ok((await ok.publish(admin.id, { build: 7, version: '2.0.0', notes: '' })).ok);
  for (const b of [7, 6]) { const r = await ok.publish(admin.id, { build: b, version: '1.9.0', notes: '' }); assert.ok(!r.ok && r.code === 'INVALID_STATE'); }
  assert.ok(!(await ok.ticket(admin.id, 7)).ok, 'no link for a build that is not newer');
  const missing = make(w, null).svc; const m = await missing.publish(admin.id, { build: 9, version: '2.1.0', notes: '' }); assert.ok(!m.ok && m.code === 'NOT_FOUND');
  const tiny = make(w, 500).svc; const t = await tiny.publish(admin.id, { build: 9, version: '2.1.0', notes: '' }); assert.ok(!t.ok && t.code === 'INVALID_INPUT');
  const off = new AppReleaseService(w.p as never, null); const o = await off.ticket(admin.id, 11); assert.ok(!o.ok && o.code === 'DELIVERY_UNAVAILABLE');
  assert.equal(((await q(`SELECT count(*)::int AS n FROM app_releases`))[0] as { n: number }).n, 1);
});

test('app releases: anyone may read the newest, and the admin routes need an administrator', { skip }, async () => {
  const w = await world({ policy: true }); const admin = await w.staff('Ada', 'admin'), plain = await w.member('Pat');
  assert.equal((await w.expect(200, null, 'GET', '/v1/app/release')).result.release, null);
  await w.expect(404, null, 'GET', '/v1/app/download');
  assert.equal((await w.expect(200, plain, 'GET', '/v1/app/release')).result.release, null);
  await q(`INSERT INTO app_releases (build, version, url, size_bytes) VALUES (7, '1.2.3', 'https://proj.supabase.co/storage/v1/object/public/apk/olora-7.apk', 5000000)`);
  const pub = (await w.expect(200, null, 'GET', '/v1/app/release')).result.release; assert.equal(pub.build, 7); assert.equal(pub.version, '1.2.3'); assert.ok(!('createdBy' in pub));
  await q(`DELETE FROM app_releases WHERE build = 7`);
  await w.refused(404, 'NOT_FOUND', plain, 'GET', '/v1/admin/app/releases');
  await w.refused(404, 'NOT_FOUND', plain, 'POST', '/v1/admin/app/ticket', { build: 3 });
  await w.refused(400, 'INVALID_INPUT', admin, 'POST', '/v1/admin/app/publish', { build: 3, version: 'x', notes: '' });
  const l = (await w.expect(200, admin, 'GET', '/v1/admin/app/releases')).result; assert.equal(l.enabled, false); assert.deepEqual(l.releases, []);
  await w.refused(503, 'DELIVERY_UNAVAILABLE', admin, 'POST', '/v1/admin/app/ticket', { build: 3 });
});

test('app releases: a finished build of APKForge publishes itself; a wrong file changes nothing', { skip }, async () => {
  const w = await world({ policy: true }), c = new Country('AA'), d = new Country('BB'), key = (x: Country) => readFileSync(join(x.dir, 'ca.key')), keys = [createHash('sha256').update(c.cert).digest('hex').toUpperCase()], LINK = 'https://zqibtjfjyvekouyhhezn.supabase.co/storage/v1/object/sign/build-artifacts/user-1/build-1.apk?token=' + 'a'.repeat(40);
  let file: Buffer = Buffer.alloc(0); const stored: Array<{ url: string; bytes: number }> = []; const http = async (url: string, init?: { method?: string; body?: Uint8Array }) => { if (url === LINK) return new Response(new Uint8Array(file)); if (url.includes('/object/apk/')) stored.push({ url, bytes: init!.body!.length }); return new Response('{}'); };
  const svc = new AppReleaseService(w.p as never, STORE, undefined, http as never, keys), send = async (o: { pack?: string; build: number; version?: string; by?: Country }) => { file = await signApk(makeApk({ pack: o.pack ?? 'com.heyolora.app', build: o.build, version: o.version ?? '2026.12.28-aaaaaaaa' }), (o.by ?? c).cert, key(o.by ?? c)); const r = await svc.fromForge(LINK); assert.ok(r.ok); return r.value; }, n = async () => ((await q('SELECT count(*)::int AS n FROM app_releases'))[0] as { n: number }).n;
  assert.deepEqual(await send({ build: 100, by: d }), { state: 'refused', why: 'other_signature' }); assert.deepEqual(await send({ build: 100, pack: 'com.other.app' }), { state: 'refused', why: 'other_app' }); assert.equal((await send({ build: 100, version: 'beta' })).why, 'version'); assert.equal(await n(), 0); assert.equal(stored.length, 0);
  assert.deepEqual(await send({ build: 100 }), { state: 'published', build: 100, version: '2026.12.28-aaaaaaaa' }); assert.deepEqual(stored, [{ url: 'https://proj.supabase.co/storage/v1/object/apk/olora-100.apk', bytes: file.length }]); const l = await svc.latest(); assert.ok(l.ok && l.value.release?.build === 100 && l.value.release.sizeBytes === file.length && l.value.release.url.endsWith('/public/apk/olora-100.apk'));
  assert.equal((await send({ build: 100 })).state, 'already'); assert.equal((await send({ build: 99 })).why, 'not_newer'); assert.equal(await n(), 1); assert.equal((await send({ build: 101 })).state, 'published');
  assert.equal(((await q(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'app_release_published' AND actor_id IS NULL`))[0] as { n: number }).n, 2);
  for (const u of ['https://127.0.0.1/x.apk?token=' + 'a'.repeat(40), LINK.replace('/user-1/', '/../user-1/')]) { const r = await svc.fromForge(u); assert.ok(!r.ok && r.code === 'INVALID_INPUT'); } c.done(); d.done();
  assert.equal((await w.call(null, 'POST', '/v1/app/apkforge', { url: 'https://evil.test/a.apk' })).status, 503, 'storage is off in this test server, so nothing is fetched'); assert.equal((await w.call(null, 'POST', '/v1/app/apkforge', {})).status, 400);
});
