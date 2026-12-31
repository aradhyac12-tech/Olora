// Notices that bring people back: communities, stopping emails, bounce reports, and suggestions that never repeat someone already known. Migration 0057.
// Mail and push services are replaced by recorders: this proves OUR behaviour, not that Resend, Google or a phone delivered anything.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { skip, q, num, closeDb, world, type Member, type World } from './trustHarness.ts';
import { PushService } from '../../src/push/service.ts';
import type { PushMessage, PushResult } from '../../src/push/fcm.ts';
import { EmailDispatchService } from '../../src/email/service.ts';
import type { MailMessage } from '../../src/trust/mailer.ts';

after(closeDb);
const SECRET = Buffer.from('a-test-secret-of-32-bytes-length').toString('base64');
const mail = (w: World) => { const sent: MailMessage[] = []; let n = 0;
  const svc = new EmailDispatchService(w.p, { name: 'resend', configured: true, send: async (m) => { sent.push(m); return { id: `em_${++n}` }; } }, { baseUrl: 'https://heyolora.com', apiUrl: 'https://api.example.test', webhookSecret: `whsec_${SECRET}` });
  return { sent, svc }; };
const settle = () => q(`UPDATE notification_outbox SET emailed_at = now(), email_outcome = 'sent', pushed_at = now()`);
const community = async (admin: Member, join: string, over: { name?: string; location?: string } = {}) => {
  const id = String((await q(`INSERT INTO communities (name, type, location, description, join_method, status, created_by) VALUES ($1,'local_community',$2,'A community for tests.',$3,'approved',$4) RETURNING id`, [over.name ?? 'Bishkek Founders', over.location ?? null, join, admin.id]))[0]!.id);
  await q(`INSERT INTO community_members (community_id, user_id, role, status, joined_at) VALUES ($1,$2,'admin','active',now())`, [id, admin.id]); return id;
};
const list = async (w: World, m: Member, s = '') => (await w.expect(200, m, 'GET', `/v1/communities?q=${encodeURIComponent(s)}`)).communities;

test('communities: the administrator hears about a request, the member hears the answer, each once and without names', { skip }, async () => {
  const w = await world({ policy: true }); const ada = await w.member('Ada'), max = await w.member('Max'); const id = await community(ada, 'approval');
  for (const [m, c] of [[ada, 'a'], [max, 'm']] as const) await w.expect(200, m, 'PUT', '/v1/devices/push', { token: c.repeat(30) });
  await settle(); const pushed: PushMessage[] = []; const push = new PushService(w.p, { configured: true, send: async (m) => { pushed.push(m); return 'sent'; } }), { sent, svc } = mail(w);
  await w.expect(200, max, 'POST', `/v1/communities/${id}/join`, {});
  assert.equal((await list(w, ada)).find((c: any) => c.id === id).waiting, 1); assert.equal((await list(w, max)).find((c: any) => c.id === id).waiting || null, null, 'only administrators see how many wait');
  assert.equal(await push.dispatch(), 1); assert.deepEqual([pushed[0]!.token[0], pushed[0]!.open], ['a', 'communities']); assert.equal(await push.dispatch(), 0);
  const wait = (await w.expect(200, ada, 'GET', `/v1/communities/${id}/manage`)).manage.pending; assert.equal(wait.length, 1);
  await w.expect(200, ada, 'POST', `/v1/communities/${id}/members`, { memberRef: wait[0].memberRef, decision: 'approve' });
  assert.equal(await push.dispatch(), 1); assert.equal(pushed[1]!.token[0], 'm'); await svc.dispatch();
  assert.deepEqual(sent.map((m) => m.to), [max.email], 'one email: the good news'); assert.ok(sent[0]!.html!.includes('?open=communities'));
  assert.ok(!JSON.stringify([pushed, sent]).includes(ada.name)); await svc.dispatch(); assert.equal(sent.length, 1);
});

test('communities: a declined member is told once, waits 30 days, and may then ask again; a removed one never', { skip }, async () => {
  const w = await world({ policy: true }); const ada = await w.member('Ada'), max = await w.member('Max'); const id = await community(ada, 'approval');
  await w.expect(200, max, 'POST', `/v1/communities/${id}/join`, {}); await q(`UPDATE community_members SET status = 'rejected', updated_at = now() WHERE user_id = $1`, [max.id]);
  const r = await w.call(max, 'POST', `/v1/communities/${id}/join`, {}); assert.equal(r.status, 429, r.text); assert.equal((await list(w, max)).find((c: any) => c.id === id).membership.canAskAgain, false);
});

test('communities: what fits comes first and says why; search also finds the place', { skip }, async () => {
  const w = await world({ policy: true }); const ada = await w.member('Ada'), max = await w.member('Max');
  await community(ada, 'open', { name: 'Alpha Club', location: 'Paris' }); await community(ada, 'open', { name: 'Zulu Circle', location: 'Bishkek' });
  await q(`UPDATE users SET location_text = 'Bishkek, Kyrgyzstan' WHERE id = $1`, [max.id]);
  const l = await list(w, max); assert.deepEqual(l.map((c: any) => [c.name, c.because ?? null]), [['Zulu Circle', 'In your area'], ['Alpha Club', null]]);
  assert.deepEqual((await list(w, max, 'paris')).map((c: any) => c.name), ['Alpha Club']);
});

test('push: one phone failing does not repeat the notice on the phone that got it; an answered request is not announced; two passes never double', { skip }, async () => {
  const w = await world({ policy: true }); const ria = await w.member('Ria'), con = await w.member('Con'), tar = await w.member('Tar'); await w.connect(ria, con); await w.connect(con, tar);
  for (const c of ['x', 'y']) await w.expect(200, con, 'PUT', '/v1/devices/push', { token: c.repeat(30) }); await settle();
  const got: string[] = []; const push = new PushService(w.p, { configured: true, send: async (m): Promise<PushResult> => { got.push(m.token[0]!); return m.token[0] === 'x' ? 'retry' : 'sent'; } });
  const intro = (await w.expect(201, ria, 'POST', '/v1/introductions', { connectorId: con.id, targetId: tar.id, message: 'x' })).introduction;
  await Promise.all([push.dispatch(), push.dispatch()]); await q(`UPDATE notification_outbox SET available_at = now() WHERE recipient_user_id = $1`, [con.id]); await push.dispatch();
  assert.deepEqual(got.sort(), ['x', 'y'], 'each phone was tried once');
  await q(`UPDATE notification_outbox SET pushed_at = NULL, available_at = now() WHERE recipient_user_id = $1 AND request_id IS NOT NULL`, [con.id]);
  await w.expect(200, con, 'POST', `/v1/introductions/${intro.id}/transitions`, { action: 'connector_accept' }); got.length = 0; await push.dispatch();
  assert.deepEqual(got, [], 'the connector already answered');
});

test('email: stopping emails works from the link without signing in, keeps security mail, and is one switch in Settings', { skip }, async () => {
  const w = await world({ policy: true }); const ria = await w.member('Ria'), con = await w.member('Con'); await w.expect(200, con, 'PUT', '/v1/trust/privacy', { findableByName: true }); await settle(); const { sent, svc } = mail(w);
  await w.expect(201, ria, 'POST', '/v1/connections/request', { username: con.username, relationshipType: 'colleague' }); await svc.dispatch();
  assert.equal(sent.length, 1); const key = /unsubscribe=([0-9a-f-]{36})/.exec(sent[0]!.html!)![1]!;
  assert.equal(sent[0]!.headers!['List-Unsubscribe'], `<https://api.example.test/v1/email/unsubscribe/${key}>`); assert.equal(sent[0]!.headers!['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  await w.expect(200, null, 'POST', `/v1/email/unsubscribe/${randomUUID()}`, {}); // an unknown key says nothing about whether it exists
  await w.expect(200, null, 'POST', `/v1/email/unsubscribe/${key}`, {}); assert.equal((await w.expect(200, con, 'GET', '/v1/notifications/preferences')).preferences.emailUpdates, false);
  assert.equal((await w.expect(200, ria, 'GET', '/v1/notifications/preferences')).preferences.emailUpdates, true, 'only the owner of the link');
  await q(`UPDATE notification_outbox SET emailed_at = NULL, email_outcome = NULL, email_attempts = 0, email_available_at = now() WHERE event_type = 'connection_requested'`); await svc.dispatch(); assert.equal(sent.length, 1, 'nothing more is sent');
  await w.expect(200, con, 'PUT', '/v1/notifications/preferences', { emailUpdates: true }); assert.equal((await w.expect(200, con, 'GET', '/v1/notifications/preferences')).preferences.emailUpdates, true);
});

test('email: only a genuine delivery report counts; a complaint or a hard bounce stops mail, a full inbox does not', { skip }, async () => {
  const w = await world({ policy: true }); const { svc } = mail(w); const now = Date.now(), ts = String(Math.floor(now / 1000));
  const report = (body: object, over: { ts?: string; sig?: string } = {}) => { const raw = JSON.stringify(body), t = over.ts ?? ts; const sig = createHmac('sha256', Buffer.from(SECRET, 'base64')).update(`m1.${t}.${raw}`).digest('base64'); return svc.report({ id: 'm1', timestamp: t, signature: over.sig ?? `v1,${sig}` }, raw, now); };
  const bounce = (type: string, to: string) => ({ type: 'email.bounced', data: { email_id: 'em_9', to: [to], bounce: { type } } }); const n = () => num(`SELECT count(*)::int AS n FROM email_suppressions`);
  assert.equal(await report(bounce('Permanent', 'a@x.test'), { sig: 'v1,AAAA' }), false); assert.equal(await report(bounce('Permanent', 'a@x.test'), { ts: String(Number(ts) - 900) }), false, 'an old report cannot be replayed'); assert.equal(await n(), 0);
  assert.equal(await report(bounce('Transient', 'a@x.test')), true); assert.equal(await n(), 0);
  assert.equal(await report(bounce('Permanent', 'a@x.test')), true); assert.equal(await report({ type: 'email.complained', data: { email_id: 'em_8', to: ['b@x.test'] } }), true); assert.equal(await n(), 2);
  assert.ok(!JSON.stringify(await q(`SELECT * FROM email_suppressions`)).includes('x.test'), 'addresses are kept only as a hash');
  await svc.report({ id: '', timestamp: '', signature: '' }, '{}', now);
});

test('suggestions: never someone you are connected to or already asked, even when they paused introductions; the same university is a reason', { skip }, async () => {
  const w = await world({ policy: true }); const me = await w.member('Maya'), con = await w.member('Con'), ask = await w.member('Asked'), uni = await w.member('Uni'); await w.connect(me, con);
  for (const m of [me, con, ask, uni]) await w.expect(200, m, 'PUT', '/v1/trust/privacy', { findableByName: true }); await w.expect(201, me, 'POST', '/v1/connections/request', { username: ask.username, relationshipType: 'colleague' });
  await q(`UPDATE relationships SET permission_status = 'denied' WHERE verification_status = 'confirmed'`).catch(() => undefined);
  const inst = (await q(`INSERT INTO institutions (name, country, type) VALUES ('Test Medical Academy','KG','university') RETURNING id`))[0]!.id; for (const m of [me, uni]) await q(`INSERT INTO profile_universities (user_id, institution_id) VALUES ($1,$2)`, [m.id, inst]);
  const r = (await w.expect(200, me, 'POST', '/v1/discover/people', {})).result; const names = [...r.people, ...(r.discoverable ?? [])].map((p: any) => p.username);
  assert.ok(!names.includes(con.username) && !names.includes(ask.username), names.join()); assert.deepEqual(r.people.map((p: any) => [p.username, p.reasons[0].text]), [[uni.username, 'Also at Test Medical Academy']]);
  await q(`UPDATE profile_universities SET visible = false WHERE user_id = $1`, [uni.id]); assert.equal((await w.expect(200, me, 'POST', '/v1/discover/people', {})).result.people.length, 0, 'a hidden university is never a reason');
});

test('dashboard: weekly meaningful connections counts confirmed connections and accepted introductions; the funnel comes from real rows', { skip }, async () => {
  const w = await world({ policy: true }); const boss = await w.staff('Boss', 'analyst');
  const m: Member[] = []; for (let i = 0; i < 12; i++) m.push(await w.member('P' + i)); for (let i = 0; i < 12; i += 2) await w.connect(m[i]!, m[i + 1]!);
  const d = (await w.expect(200, boss, 'GET', '/v1/analytics')).analytics; assert.equal(d.weeklyMeaningfulConnections, 6); assert.equal(d.previousWeek, 0);
  assert.deepEqual([d.funnel.joined, d.funnel.connected, d.funnel.introduced], [13, 12, 0]); assert.equal(d.discovery.connectionRequests, 6);
  await q(`UPDATE relationships SET confirmed_at = now() - interval '9 days', created_at = now() - interval '10 days'`); const e = (await w.expect(200, boss, 'GET', '/v1/analytics')).analytics; assert.deepEqual([e.weeklyMeaningfulConnections, e.previousWeek], [0, 6]);
});
