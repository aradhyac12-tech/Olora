// Email on the existing notification outbox. Resend is replaced by a recording mailer: no email is ever sent. Proves OUR behaviour (what is queued, to whom,
// retries, idempotency, privacy), not Resend's service.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';
import { EmailDispatchService, MAX_ATTEMPTS } from '../../src/email/service.ts';
import { MailError, noMailer, type MailMessage, type Mailer } from '../../src/trust/mailer.ts';

after(async () => { await closeDb(); });
const BASE = 'https://heyolora.com';
function rig(w: any) {
  const sent: MailMessage[] = []; let fail: (() => Error | null) = () => null, n = 0;
  const mailer: Mailer = { name: 'resend', configured: true, send: async (m) => { const e = fail(); if (e) throw e; sent.push(m); return { id: `em_${++n}` }; } };
  const svc = new EmailDispatchService(w.p, mailer, { baseUrl: BASE });
  return { sent, svc, failWith: (f: () => Error | null) => { fail = f; }, due: () => q(`UPDATE notification_outbox SET email_available_at = now() WHERE emailed_at IS NULL`) };
}
const rows = () => q(`SELECT event_type, recipient_user_id, email_outcome, email_attempts, email_message_id, email_error FROM notification_outbox ORDER BY id`);
const flow = async (w: any) => {
  const a = await w.member('Ana'), c = await w.member('Carl'), t = await w.member('Tara'); await w.connect(a, c); await w.connect(c, t);
  const intro = (await w.expect(201, a, 'POST', '/v1/introductions', { connectorId: c.id, targetId: t.id, message: 'PRIVATE-NOTE-7731' })).introduction;
  return { a, c, t, intro, act: (m: any, action: string) => w.expect(200, m, 'POST', `/v1/introductions/${intro.id}/transitions`, { action }) };
};

test('email: welcome is queued once at registration, mailed once with a provider id, and never again', { skip }, async () => {
  const w = await world({ policy: true }); const r = rig(w); const a = await w.member('Ana');
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM notification_outbox WHERE event_type='welcome'`))[0]!.n), 1);
  assert.equal(await r.svc.dispatch(), 1);
  assert.equal(r.sent.length, 1); assert.equal(r.sent[0]!.to, a.email); assert.equal(r.sent[0]!.subject, 'Welcome to Olora');
  assert.ok(r.sent[0]!.html!.includes('Hi Ana,') && r.sent[0]!.text.includes('Hi Ana,') && r.sent[0]!.idempotencyKey!.startsWith('olora-outbox-'));
  const row = (await rows())[0]!; assert.deepEqual([row.email_outcome, row.email_attempts, row.email_message_id], ['sent', 1, 'em_1']);
  assert.equal(await r.svc.dispatch(), 0, 'a second pass sends nothing'); assert.equal(r.sent.length, 1);
  await q(`INSERT INTO notification_outbox (event_type, recipient_user_id, payload) VALUES ('welcome', $1, '{}') ON CONFLICT DO NOTHING`, [a.id]); // a repeat event is ignored by the outbox itself
  assert.equal(Number((await q(`SELECT count(*)::int AS n FROM notification_outbox WHERE event_type='welcome'`))[0]!.n), 1);
  // opening or refreshing screens creates no events
  for (let i = 0; i < 3; i++) { await w.expect(200, a, 'GET', '/v1/introductions'); await w.expect(200, a, 'GET', '/v1/trust'); }
  assert.equal(await r.svc.dispatch(), 0);
});

test('email: introduction events reach only the people who may see them, with no private details, once each', { skip }, async () => {
  const w = await world({ policy: true }); const r = rig(w); const { a, c, t, act } = await flow(w);
  await q(`UPDATE notification_outbox SET emailed_at = now(), email_outcome = 'sent' WHERE event_type <> 'introduction_requested'`);
  // the request was made: the connector is invited, nobody else is mailed
  assert.equal(await r.svc.dispatch(), 1); assert.deepEqual(r.sent.map((m) => [m.to, m.subject]), [[c.email, 'A new introduction request on Olora']]);
  r.sent.length = 0; await act(c, 'connector_accept');
  assert.equal(await r.svc.dispatch(), 1); assert.deepEqual(r.sent.map((m) => [m.to, m.subject]), [[t.email, 'An introduction is waiting for your answer']], 'the target hears only after the connector agreed');
  r.sent.length = 0; await act(t, 'target_accept');
  assert.equal(await r.svc.dispatch(), 2); assert.deepEqual(r.sent.map((m) => m.to).sort(), [a.email, c.email].sort()); assert.ok(r.sent.every((m) => m.subject === 'Your introduction was accepted'));
  const people = [a, c, t]; for (const m of [...r.sent]) for (const o of people.filter((x) => x.email !== m.to)) for (const secret of [o.email, o.name, 'PRIVATE-NOTE-7731']) assert.ok(!m.html!.includes(secret) && !m.text.includes(secret), `no ${secret} in the mail to ${m.to}`);
  assert.equal(await r.svc.dispatch(), 0, 'nothing is mailed twice');
});

test('email: a blocked or read event is not mailed, and an inactive account gets nothing', { skip }, async () => {
  const w = await world({ policy: true }); const r = rig(w); const { a, c, t } = await flow(w); await q(`UPDATE notification_outbox SET emailed_at = now(), email_outcome = 'sent' WHERE event_type <> 'introduction_requested'`);
  await q(`UPDATE notification_outbox SET read_at = now() WHERE event_type = 'introduction_requested'`);
  assert.equal(await r.svc.dispatch(), 0); assert.equal((await rows()).find((x) => x.event_type === 'introduction_requested')!.email_outcome, 'skipped', 'already read in the app');
  const w2 = await world({ policy: true }); const r2 = rig(w2); const f = await flow(w2); await q(`UPDATE notification_outbox SET emailed_at = now(), email_outcome = 'sent' WHERE event_type <> 'introduction_requested'`);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [f.c.id, f.a.id]);
  assert.equal(await r2.svc.dispatch(), 0, 'the connector blocked the requester: no invitation email'); void a; void c; void t;
  const w3 = await world({ policy: true }); const r3 = rig(w3); const g = await w3.member('Gone'); await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [g.id]);
  assert.equal(await r3.svc.dispatch(), 0); assert.equal(r3.sent.length, 0);
});

test('email: transient failures retry with backoff, permanent ones stop, the cap ends the retries', { skip }, async () => {
  const w = await world({ policy: true }); const r = rig(w); await w.member('Ana');
  r.failWith(() => new MailError('mail_http_429', false, 429));
  assert.equal(await r.svc.dispatch(), 0); let row = (await q(`SELECT emailed_at, email_attempts, email_error, email_available_at > now() + interval '30 seconds' AS later FROM notification_outbox`))[0]!;
  assert.deepEqual([row.emailed_at, row.email_attempts, row.email_error, row.later], [null, 1, 'mail_http_429', true], 'first failure: retry in about a minute');
  assert.equal(await r.svc.dispatch(), 0); assert.equal(Number((await q(`SELECT email_attempts FROM notification_outbox`))[0]!.email_attempts), 1, 'not retried before it is due');
  await r.due(); r.failWith(() => null); assert.equal(await r.svc.dispatch(), 1); row = (await q(`SELECT email_outcome, email_attempts FROM notification_outbox`))[0]!; assert.deepEqual([row.email_outcome, row.email_attempts], ['sent', 2]);
  // permanent
  const w2 = await world({ policy: true }); const r2 = rig(w2); await w2.member('Ana'); r2.failWith(() => new MailError('mail_http_422', true, 422));
  assert.equal(await r2.svc.dispatch(), 0); const p = (await q(`SELECT emailed_at IS NOT NULL AS closed, email_outcome, email_attempts, email_error FROM notification_outbox`))[0]!; assert.deepEqual([p.closed, p.email_outcome, p.email_attempts, p.email_error], [true, 'failed', 1, 'mail_http_422']);
  await r2.due(); assert.equal(await r2.svc.dispatch(), 0); assert.equal(Number((await q(`SELECT email_attempts FROM notification_outbox`))[0]!.email_attempts), 1, 'a permanent failure is never retried');
  // network errors forever: stop at the cap
  const w3 = await world({ policy: true }); const r3 = rig(w3); await w3.member('Ana'); r3.failWith(() => new MailError('mail_network', false));
  for (let i = 0; i < MAX_ATTEMPTS + 2; i++) { await r3.due(); await r3.svc.dispatch(); }
  const e = (await q(`SELECT email_outcome, email_attempts FROM notification_outbox`))[0]!; assert.deepEqual([e.email_outcome, e.email_attempts], ['failed', MAX_ATTEMPTS]);
});

test('email: a delivery failure never blocks or fails the request that caused the event', { skip }, async () => {
  const w = await world({ policy: true }); const r = rig(w); r.failWith(() => new MailError('mail_network', false));
  const { act, c } = await flow(w); assert.equal((await act(c, 'connector_accept')).introduction.status, 'pending_target'); assert.equal(await r.svc.dispatch(), 0);
});

test('email: an old backlog is not mailed, and with no provider nothing is touched', { skip }, async () => {
  const w = await world({ policy: true }); const r = rig(w); await w.member('Ana'); await q(`UPDATE notification_outbox SET created_at = now() - interval '3 days'`);
  assert.equal(await r.svc.dispatch(), 0); assert.equal((await rows())[0]!.email_outcome, 'skipped');
  const w2 = await world({ policy: true }); await w2.member('Ana'); const off = new EmailDispatchService(w2.p, noMailer, { baseUrl: BASE });
  assert.equal(await off.dispatch(), 0); const pend = (await q(`SELECT emailed_at, email_attempts FROM notification_outbox`))[0]!; assert.deepEqual([pend.emailed_at, pend.email_attempts], [null, 0], 'rows wait until a provider exists');
});

test('email: the first person to confirm a connection hears once when it becomes mutual', { skip }, async () => {
  const w = await world({ policy: true }); const r = rig(w); const a = await w.member('Ana'), b = await w.member('Bo'); await w.connect(a, b);
  await q(`UPDATE notification_outbox SET emailed_at = now(), email_outcome = 'sent' WHERE event_type = 'welcome'`);
  const ev = await q(`SELECT recipient_user_id FROM notification_outbox WHERE event_type = 'connection_confirmed'`); assert.deepEqual(ev.map((x) => x.recipient_user_id), [b.id === ev[0]?.recipient_user_id ? b.id : a.id]); assert.equal(ev.length, 1);
  assert.equal(await r.svc.dispatch(), 1); assert.equal(r.sent[0]!.subject, 'Your connection is confirmed'); assert.ok(!r.sent[0]!.text.includes('Bo') || r.sent[0]!.to === b.email);
  assert.equal(await r.svc.dispatch(), 0);
});

test('connection request notices: asked, accepted and declined each reach the right person once; a withdrawn request is never pushed', { skip }, async () => {
  const w = await world({ policy: true }); const a = await w.member('Ann'), b = await w.member('Ben'), c = await w.member('Cy'), d = await w.member('Dee');
  const ev = async (id: string) => (await q(`SELECT event_type, count(*)::int AS n FROM notification_outbox WHERE recipient_user_id = $1 AND event_type LIKE 'connection_%' GROUP BY 1 ORDER BY 1`, [id])) as Array<{ event_type: string; n: number }>;
  const ask = async (who: typeof a, whom: typeof a) => (await w.expect(201, who, 'POST', '/v1/connections/request', { username: whom.username, relationshipType: 'acquaintance' })).connection;
  const r1 = await ask(a, b);
  assert.deepEqual(await ev(b.id), [{ event_type: 'connection_requested', n: 1 }]); assert.deepEqual(await ev(a.id), []);
  await w.expect(200, b, 'POST', `/v1/connections/${r1.id}/decline`);
  assert.deepEqual(await ev(a.id), [{ event_type: 'connection_declined', n: 1 }]);
  const r2 = await ask(a, c); await w.expect(200, c, 'POST', `/v1/connections/${r2.id}/confirm`);
  assert.deepEqual(await ev(a.id), [{ event_type: 'connection_confirmed', n: 1 }, { event_type: 'connection_declined', n: 1 }]);
  const r3 = await ask(a, d); await w.expect(200, a, 'POST', `/v1/connections/${r3.id}/revoke`); // withdrawn before Dee answered
  const { PushService } = await import('../../src/push/service.ts');
  const sent: string[] = [];
  const push = new PushService(w.p as never, { configured: true, send: async (m: { body: string; token: string }) => { sent.push(`${m.token}|${m.body}`); return 'sent' as const; } } as never);
  for (const u of [a, b, c, d]) await q(`INSERT INTO device_tokens (user_id, token) VALUES ($1, $2)`, [u.id, `token-${u.username}-0123456789abcdef`]);
  await q(`UPDATE notification_outbox SET pushed_at = now() WHERE event_type NOT LIKE 'connection_%'`);
  await push.dispatch();
  const to = (u: typeof a) => sent.filter((x) => x.startsWith(`token-${u.username}-`)).map((x) => x.split('|')[1]);
  assert.deepEqual(to(b), []);                                   // Ben's request was declined: the old notice is not pushed any more
  assert.deepEqual(to(d), []);                                   // Dee's was withdrawn
  assert.deepEqual(to(a).sort(), ['Your connection request was accepted.', 'Your connection request was not accepted.']);
  const r4 = await ask(b, c); void r4; await push.dispatch();
  assert.deepEqual(to(c), ['Someone wants to connect with you.']);
});
