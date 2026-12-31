// App releases: only administrators upload; the file must really be in storage; build numbers only go up; apps can read the newest.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';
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
