// OLOra Bridge: the real app, real sessions, real PostgreSQL. Journeys A to F, authorization, concurrency, safety and privacy.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closeDb, db, num, q, skip, world, type Member, type World } from './trustHarness.ts';
import { PushService } from '../../src/push/service.ts';
import type { PushMessage } from '../../src/push/fcm.ts';
import { runRetention } from '../../src/growth/retention.ts';
import { BridgeService } from '../../src/bridge/service.ts';
import { checkCoreSchema } from '../../src/server/coreSchema.ts';

after(async () => { await closeDb(); });
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function pair(w: World) {
  const a = await w.member('Aiko Tanaka'), b = await w.member('Bruno Silva'), x = await w.member('Xavier Outsider');
  const connectionId = await w.connect(a, b);
  const conv = (await w.expect(201, a, 'POST', '/v1/conversations', { connectionId })).conversation;
  return { a, b, x, connectionId, id: conv.id as string };
}
const say = (w: World, as: Member, id: string, body: string, clientId = randomUUID()) => w.call(as, 'POST', `/v1/conversations/${id}/messages`, { clientId, body });
async function introduced(w: World) {
  const r = await w.member('Rhea Requester'), c = await w.member('Chen Connector'), t = await w.member('Tomas Target');
  await w.connect(r, c); await w.connect(c, t);
  await q(`UPDATE relationships SET permission_status = 'granted'`);
  const intro = (await w.expect(201, r, 'POST', '/v1/introductions', { connectorId: c.id, targetId: t.id, message: 'I would like to meet Tomas.' })).introduction;
  const step = (m: Member, action: string) => w.expect(200, m, 'POST', `/v1/introductions/${intro.id}/transitions`, { action });
  return { r, c, t, introId: intro.id as string, step };
}

test('schema: 0066 is complete, closed to the public API roles, and reported when missing', { skip }, async () => {
  const p = await db();
  assert.deepEqual((await checkCoreSchema(p)).filter((m) => m.migration === '0066_bridge'), []);
  assert.equal(await num(`SELECT count(*)::int AS n FROM pg_class WHERE relname = ANY($1::text[]) AND relrowsecurity`, [['conversations', 'conversation_participants', 'messages', 'activity_proposals', 'activity_confirmations', 'chat_closures', 'report_messages']]), 7);
  assert.equal(await num(`SELECT count(*)::int AS n FROM pg_policies WHERE tablename = 'messages'`), 0);
  assert.equal(await num(`SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE table_name = 'messages' AND grantee IN ('PUBLIC','anon','authenticated')`), 0);
});

test('A: connected people talk; history survives reopening; nobody else gets anything', { skip }, async () => {
  const w = await world();
  const { a, b, x, connectionId, id } = await pair(w);
  assert.equal((await say(w, a, id, 'Hello Bruno,\nhow are you?')).status, 201);
  let inbox = await w.expect(200, b, 'GET', '/v1/conversations');
  assert.equal(inbox.unread, 1); assert.equal(inbox.conversations[0].canSend, true);
  let thread = await w.expect(200, b, 'GET', `/v1/conversations/${id}`);
  assert.equal(thread.messages[0].body, 'Hello Bruno,\nhow are you?'); assert.equal(thread.messages[0].mine, false); assert.equal(thread.messages[0].clientId, null);
  await w.expect(200, b, 'POST', `/v1/conversations/${id}/read`, { upTo: thread.messages[0].id });
  assert.equal((await w.expect(200, b, 'GET', '/v1/conversations')).unread, 0);
  assert.equal((await say(w, b, id, 'Fine, thanks')).status, 201);
  const again = await w.expect(200, a, 'POST', '/v1/conversations', { connectionId });
  assert.equal(again.conversation.id, id); assert.equal(again.created, false);
  thread = await w.expect(200, a, 'GET', `/v1/conversations/${id}`);
  assert.deepEqual(thread.messages.map((m: any) => m.body), ['Hello Bruno,\nhow are you?', 'Fine, thanks']);
  assert.ok(!JSON.stringify(thread).includes(b.email) && !JSON.stringify(thread).includes(b.id), 'no email and no user id of the other person');
  for (const [method, url, body] of [['GET', `/v1/conversations/${id}`], ['POST', `/v1/conversations/${id}/messages`, { clientId: randomUUID(), body: 'x' }], ['POST', `/v1/conversations/${id}/read`, { upTo: '1' }],
    ['PUT', `/v1/conversations/${id}/mute`, { muted: true }], ['DELETE', `/v1/conversations/${id}`], ['POST', `/v1/conversations/${id}/proposals`, { clientId: randomUUID(), activity: 'coffee', startsAt: inHours(24), timeZone: 'UTC' }]] as const) {
    await w.refused(404, 'NOT_FOUND', x, method, url, body);
  }
  await w.refused(404, 'NOT_FOUND', x, 'POST', '/v1/conversations', { connectionId });
  await w.refused(400, 'INVALID_INPUT', a, 'POST', '/v1/conversations', { userId: b.id });
  await w.refused(400, 'INVALID_INPUT', a, 'POST', `/v1/conversations/${id}/messages`, { clientId: randomUUID(), body: 'x', senderId: b.id });
  await w.refused(400, 'INVALID_INPUT', a, 'POST', `/v1/conversations/${id}/messages`, { clientId: randomUUID(), body: '   ' });
  await w.refused(400, 'INVALID_INPUT', a, 'POST', `/v1/conversations/${id}/messages`, { clientId: randomUUID(), body: 'y'.repeat(2001) });
  assert.equal((await w.call(null, 'GET', `/v1/conversations/${id}`)).status, 401);
  assert.equal((await w.expect(200, x, 'GET', '/v1/conversations')).conversations.length, 0);
  // The database itself refuses a third participant and a message from one.
  await assert.rejects(q(`INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1,$2)`, [id, x.id]));
  await assert.rejects(q(`INSERT INTO messages (conversation_id, sender_id, client_id, body) VALUES ($1,$2,$3,'no')`, [id, x.id, randomUUID()]));
});

test('pagination keeps a stable order; older pages do not repeat', { skip }, async () => {
  const w = await world();
  const { a, b, id } = await pair(w);
  await say(w, b, id, 'first');
  await q(`INSERT INTO messages (conversation_id, sender_id, client_id, body) SELECT $1, $2, gen_random_uuid(), 'm' || g FROM generate_series(1, 70) g`, [id, a.id]);
  const p1 = await w.expect(200, a, 'GET', `/v1/conversations/${id}`);
  assert.equal(p1.messages.length, 30); assert.equal(p1.hasMore, true); assert.equal(p1.messages.at(-1).body, 'm70'); assert.equal(p1.messages[0].body, 'm41');
  const p2 = await w.expect(200, a, 'GET', `/v1/conversations/${id}?before=${p1.messages[0].id}`);
  const p3 = await w.expect(200, a, 'GET', `/v1/conversations/${id}?before=${p2.messages[0].id}`);
  assert.equal(p3.hasMore, false);
  assert.deepEqual([...p3.messages, ...p2.messages, ...p1.messages].map((m: any) => m.body), ['first', ...Array.from({ length: 70 }, (_, i) => `m${i + 1}`)]);
  const newer = await w.expect(200, a, 'GET', `/v1/conversations/${id}?after=${p1.messages.at(-3).id}`);
  assert.deepEqual(newer.messages.map((m: any) => m.body), ['m69', 'm70']);
});

test('B: only an accepted introduction opens a chat, for the two introduced and never the connector', { skip }, async () => {
  const w = await world();
  const { r, c, t, introId, step } = await introduced(w);
  await w.refused(404, 'NOT_FOUND', r, 'POST', '/v1/conversations', { introductionId: introId });
  await step(c, 'connector_accept');
  await w.refused(404, 'NOT_FOUND', t, 'POST', '/v1/conversations', { introductionId: introId });
  await step(t, 'target_accept');
  await w.refused(404, 'NOT_FOUND', c, 'POST', '/v1/conversations', { introductionId: introId });
  const first = await w.expect(201, r, 'POST', '/v1/conversations', { introductionId: introId });
  const second = await w.expect(200, t, 'POST', '/v1/conversations', { introductionId: introId });
  const id = first.conversation.id;
  assert.equal(second.conversation.id, id); assert.equal(first.conversation.introducedBy, 'Chen Connector'); assert.equal(first.conversation.basis, 'introduction');
  assert.ok((await w.expect(200, r, 'GET', `/v1/conversations/${id}`)).starters.some((s: any) => s.text.includes('Chen Connector introduced us')));
  assert.equal((await say(w, r, id, 'Nice to meet you')).status, 201);
  assert.equal((await say(w, t, id, 'You too')).status, 201);
  assert.deepEqual((await w.expect(200, r, 'GET', `/v1/conversations/${id}`)).starters, [], 'no starters once talking');
  await w.refused(404, 'NOT_FOUND', c, 'GET', `/v1/conversations/${id}`);
  assert.equal((await w.expect(200, c, 'GET', '/v1/conversations')).conversations.length, 0);
  // Retention removes old requests; the two can still talk.
  await q(`DELETE FROM introduction_requests WHERE id = $1`, [introId]);
  assert.equal((await say(w, r, id, 'Still here')).status, 201);
  // The connector leaving the network changes nothing for the pair.
  await q(`UPDATE relationships SET revoked_at = now() WHERE $1 IN (source_user_id, target_user_id)`, [c.id]);
  assert.equal((await say(w, t, id, 'Yes')).status, 201);
});

test('a connection request alone grants nothing', { skip }, async () => {
  const w = await world();
  const a = await w.member('Ana One'), b = await w.member('Ben Two');
  const asked = (await w.expect(201, a, 'POST', '/v1/connections/request', { username: b.username, relationshipType: 'colleague' })).connection;
  await w.refused(404, 'NOT_FOUND', a, 'POST', '/v1/conversations', { connectionId: asked.id });
  assert.equal((await q(`SELECT wcim_chat_basis($1,$2) AS b`, [a.id, b.id]))[0]!.b, null);
});

test('C: propose, counter, accept, cancel, expire: only the right person, only the offer they saw', { skip }, async () => {
  const w = await world();
  const { a, b, x, id } = await pair(w);
  const clientId = randomUUID(), offer = { clientId, activity: 'coffee', startsAt: inHours(48), timeZone: 'Asia/Bishkek', venue: 'Library cafe', note: 'Short one' };
  const made = await w.expect(201, a, 'POST', `/v1/conversations/${id}/proposals`, offer);
  const again = await w.expect(200, a, 'POST', `/v1/conversations/${id}/proposals`, offer);
  assert.equal(again.proposal.id, made.proposal.id); assert.equal(await num(`SELECT count(*)::int AS n FROM activity_proposals`), 1);
  assert.equal(made.proposal.status, 'pending'); assert.deepEqual(made.proposal.can, ['cancel']);
  const seen = (await w.expect(200, b, 'GET', `/v1/conversations/${id}`)).proposals[0];
  assert.deepEqual(seen.can, ['accept', 'counter', 'decline']); assert.equal(seen.waitingForMe, true);
  const url = `/v1/proposals/${made.proposal.id}/respond`;
  await w.refused(409, 'INVALID_STATE', a, 'POST', url, { action: 'accept', revision: 1 });
  await w.refused(404, 'NOT_FOUND', x, 'POST', url, { action: 'accept', revision: 1 });
  const moved = await w.expect(200, b, 'POST', url, { action: 'counter', revision: 1, startsAt: inHours(72), timeZone: 'Europe/London' });
  assert.equal(moved.proposal.revision, 2); assert.equal(moved.proposal.status, 'pending'); assert.equal(moved.proposal.timeZone, 'Europe/London');
  await w.refused(409, 'INVALID_STATE', a, 'POST', url, { action: 'accept', revision: 1 }); // the old time cannot be accepted by mistake
  const yes = await w.expect(200, a, 'POST', url, { action: 'accept', revision: 2 });
  assert.equal(yes.proposal.status, 'accepted');
  assert.equal((await w.expect(200, a, 'POST', url, { action: 'accept', revision: 2 })).proposal.status, 'accepted', 'a repeated answer is not an error');
  await w.refused(409, 'INVALID_STATE', b, 'POST', url, { action: 'decline', revision: 2 });
  assert.equal((await w.expect(200, b, 'GET', `/v1/conversations/${id}`)).proposals[0].status, 'accepted');
  assert.equal((await w.expect(200, b, 'POST', url, { action: 'cancel', revision: 2 })).proposal.status, 'cancelled');

  await w.refused(400, 'INVALID_INPUT', a, 'POST', `/v1/conversations/${id}/proposals`, { ...offer, clientId: randomUUID(), startsAt: inHours(-1) });
  await w.refused(400, 'INVALID_INPUT', a, 'POST', `/v1/conversations/${id}/proposals`, { ...offer, clientId: randomUUID(), timeZone: 'Mars/Olympus' });
  await w.refused(400, 'INVALID_INPUT', a, 'POST', `/v1/conversations/${id}/proposals`, { ...offer, clientId: randomUUID(), activity: 'custom' });
  const old = (await w.expect(201, a, 'POST', `/v1/conversations/${id}/proposals`, { ...offer, clientId: randomUUID() })).proposal;
  await q(`UPDATE activity_proposals SET expires_at = now() - interval '1 minute' WHERE id = $1`, [old.id]);
  await w.refused(410, 'EXPIRED', b, 'POST', `/v1/proposals/${old.id}/respond`, { action: 'accept', revision: 1 });
  assert.equal((await w.expect(200, b, 'GET', `/v1/conversations/${id}`)).proposals.find((p: any) => p.id === old.id).status, 'expired');
  await runRetention(await db());
  assert.equal((await q(`SELECT status FROM activity_proposals WHERE id = $1`, [old.id]))[0]!.status, 'expired');

  for (let i = 0; i < 3; i++) await w.expect(201, a, 'POST', `/v1/conversations/${id}/proposals`, { ...offer, clientId: randomUUID() });
  await w.refused(429, 'QUOTA_EXCEEDED', a, 'POST', `/v1/conversations/${id}/proposals`, { ...offer, clientId: randomUUID() });
});

test('a meeting counts only when both say they met', { skip }, async () => {
  const w = await world();
  const { a, b, id } = await pair(w);
  const p = (await w.expect(201, a, 'POST', `/v1/conversations/${id}/proposals`, { clientId: randomUUID(), activity: 'walk', startsAt: inHours(24), timeZone: 'UTC' })).proposal;
  await w.expect(200, b, 'POST', `/v1/proposals/${p.id}/respond`, { action: 'accept', revision: 1 });
  await w.refused(409, 'INVALID_STATE', a, 'POST', `/v1/proposals/${p.id}/met`, { met: true });
  await q(`UPDATE activity_proposals SET starts_at = now() - interval '2 hours' WHERE id = $1`, [p.id]);
  const confirmed = () => num(`SELECT coalesce(sum(n),0)::int AS n FROM metric_daily WHERE metric = 'meeting_confirmed_by_participants'`);
  await w.expect(200, a, 'POST', `/v1/proposals/${p.id}/met`, { met: true });
  await w.expect(200, a, 'POST', `/v1/proposals/${p.id}/met`, { met: true });
  assert.equal(await confirmed(), 0);
  const both = await w.expect(200, b, 'POST', `/v1/proposals/${p.id}/met`, { met: true });
  assert.equal(both.proposal.met.both, true); assert.equal(await confirmed(), 1);
});

test('D: a block stops messages and plans, on every path, and unblocking does not reopen', { skip }, async () => {
  const w = await world();
  const { r, c, t, introId, step } = await introduced(w);
  await step(c, 'connector_accept'); await step(t, 'target_accept');
  const id = (await w.expect(201, r, 'POST', '/v1/conversations', { introductionId: introId })).conversation.id;
  await say(w, r, id, 'hello'); await say(w, t, id, 'hi');
  const plan = (await w.expect(201, r, 'POST', `/v1/conversations/${id}/proposals`, { clientId: randomUUID(), activity: 'call', startsAt: inHours(30), timeZone: 'UTC' })).proposal;
  await w.expect(201, t, 'POST', '/v1/blocks', { subject: { conversationId: id } });
  for (const m of [r, t]) {
    await w.refused(422, 'NOT_ELIGIBLE', m, 'POST', `/v1/conversations/${id}/messages`, { clientId: randomUUID(), body: 'let me in' });
    await w.refused(422, 'NOT_ELIGIBLE', m, 'POST', `/v1/conversations/${id}/proposals`, { clientId: randomUUID(), activity: 'call', startsAt: inHours(30), timeZone: 'UTC' });
  }
  assert.equal((await q(`SELECT status FROM activity_proposals WHERE id = $1`, [plan.id]))[0]!.status, 'cancelled');
  const view = await w.expect(200, r, 'GET', `/v1/conversations/${id}`);
  assert.equal(view.conversation.canSend, false); assert.equal(view.messages.length, 2, 'history is not silently deleted'); assert.equal(view.conversation.with.username, null);
  // the old accepted introduction is not a way round it, before or after unblocking
  assert.equal((await w.expect(200, r, 'POST', '/v1/conversations', { introductionId: introId })).conversation.canSend, false);
  const block = (await w.expect(200, t, 'GET', '/v1/blocks')).blocks[0];
  await w.expect(200, t, 'DELETE', `/v1/blocks/${block.id}`);
  await w.refused(422, 'NOT_ELIGIBLE', r, 'POST', `/v1/conversations/${id}/messages`, { clientId: randomUUID(), body: 'again' });
  assert.equal((await w.expect(200, r, 'POST', '/v1/conversations', { introductionId: introId })).conversation.canSend, false);
  // only a new connection that both confirm reopens it
  const connectionId = await w.connect(r, t);
  const reopened = await w.expect(200, r, 'POST', '/v1/conversations', { connectionId });
  assert.equal(reopened.conversation.id, id); assert.equal(reopened.conversation.canSend, true);
});

test('removing a connection closes the conversation and keeps the history', { skip }, async () => {
  const w = await world();
  const { a, b, connectionId, id } = await pair(w);
  await say(w, a, id, 'before');
  await w.expect(200, b, 'POST', `/v1/connections/${connectionId}/revoke`);
  await w.refused(422, 'NOT_ELIGIBLE', a, 'POST', `/v1/conversations/${id}/messages`, { clientId: randomUUID(), body: 'after' });
  assert.equal((await w.expect(200, a, 'GET', `/v1/conversations/${id}`)).messages.length, 1);
});

test('E: a retried or doubled send is stored once; many opens make one conversation', { skip }, async () => {
  const w = await world();
  const a = await w.member('Con Current'), b = await w.member('Par Allel');
  const connectionId = await w.connect(a, b);
  const opens = await Promise.all(Array.from({ length: 8 }, (_, i) => w.call(i % 2 ? a : b, 'POST', '/v1/conversations', { connectionId })));
  assert.ok(opens.every((r) => r.status === 200 || r.status === 201), opens.map((r) => r.status).join());
  assert.equal(await num(`SELECT count(*)::int AS n FROM conversations`), 1);
  assert.equal(await num(`SELECT count(*)::int AS n FROM conversation_participants`), 2);
  const id = opens[0]!.json.conversation.id, clientId = randomUUID();
  const sends = await Promise.all(Array.from({ length: 6 }, () => say(w, a, id, 'only once', clientId)));
  assert.deepEqual(sends.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 201]);
  assert.equal(new Set(sends.map((r) => r.json.message.id)).size, 1);
  assert.equal(await num(`SELECT count(*)::int AS n FROM messages`), 1);
  assert.equal((await say(w, a, id, 'a different text', clientId)).status, 422);
});

test('a message cannot slip past a block that is being written', { skip }, async () => {
  const w = await world();
  const { r, c, t, introId, step } = await introduced(w); // no relationship row between the two: only the pair lock orders these
  await step(c, 'connector_accept'); await step(t, 'target_accept');
  const id = (await w.expect(201, r, 'POST', '/v1/conversations', { introductionId: introId })).conversation.id;
  const blocker = await (await db()).connect();
  try {
    await blocker.query('BEGIN');
    await blocker.query(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [t.id, r.id]);
    let done = false;
    const sending = new BridgeService(await db()).send(r.id, id, randomUUID(), 'racing').then((o) => { done = true; return o; });
    await sleep(400);
    assert.equal(done, false, 'the send waits for the block');
    await blocker.query('COMMIT');
    const o = await sending;
    assert.deepEqual(o, { ok: false, code: 'NOT_ELIGIBLE' });
  } finally { await blocker.query('ROLLBACK').catch(() => {}); blocker.release(); }
  assert.equal(await num(`SELECT count(*)::int AS n FROM messages`), 0);
});

test('reports: the reviewer sees the reported message and no other; only the other person’s messages can be attached', { skip }, async () => {
  const w = await world();
  const { a, b, x, id } = await pair(w);
  const mod = await w.staff('Mo Derator', 'moderator');
  await say(w, a, id, 'PRIVATE-other-text-551');
  const bad = (await say(w, b, id, 'REPORTED-text-992')).json.message;
  const mine = (await say(w, a, id, 'my own words')).json.message;
  const report = (subject: unknown, messageId: string, as: Member) => w.call(as, 'POST', '/v1/reports', { subject, reason: 'harassment', messageId });
  assert.equal((await report({ conversationId: id }, mine.id, a)).status, 404);
  assert.equal((await report({ conversationId: id }, bad.id, x)).status, 404);
  const made = await report({ conversationId: id }, bad.id, a);
  assert.equal(made.status, 201, made.text);
  assert.equal((await report({ conversationId: id }, bad.id, a)).status, 201);
  assert.equal(await num(`SELECT count(*)::int AS n FROM report_messages`), 1);
  const detail = await w.call(mod, 'GET', `/v1/moderation/reports/${made.json.report.id}`);
  assert.equal(detail.status, 200, detail.text);
  assert.ok(detail.text.includes('REPORTED-text-992') && !detail.text.includes('PRIVATE-other-text-551') && !detail.text.includes('my own words'));
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'report_viewed' AND actor_id = $1`, [mod.id]), 1);
  await w.refused(404, 'NOT_FOUND', mod, 'GET', `/v1/conversations/${id}`);
  // evidence outlives "delete for me" by both, and the retention run
  await w.expect(200, a, 'DELETE', `/v1/conversations/${id}`); await w.expect(200, b, 'DELETE', `/v1/conversations/${id}`);
  await runRetention(await db());
  assert.equal(await num(`SELECT count(*)::int AS n FROM messages`), 0);
  assert.equal((await q(`SELECT body FROM report_messages`))[0]!.body, 'REPORTED-text-992');
});

test('delete for me, spam limits and account restrictions', { skip }, async () => {
  const w = await world();
  const { a, b, id } = await pair(w);
  for (let i = 0; i < 5; i++) assert.equal((await say(w, a, id, `ping ${i}`)).status, 201);
  const sixth = await say(w, a, id, 'ping 6'); assert.equal(sixth.status, 429); assert.equal(sixth.json.error.code, 'COOLDOWN');
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'chat_flood_refused' AND actor_id = $1`, [a.id]), 1);
  assert.equal((await say(w, b, id, 'here')).status, 201);
  assert.equal((await say(w, a, id, 'ping 6')).status, 201);
  await w.expect(200, a, 'DELETE', `/v1/conversations/${id}`);
  assert.equal((await w.expect(200, a, 'GET', '/v1/conversations')).conversations.length, 0);
  assert.equal((await w.expect(200, a, 'GET', `/v1/conversations/${id}`)).messages.length, 0);
  assert.equal((await w.expect(200, b, 'GET', `/v1/conversations/${id}`)).messages.length, 7, 'the other person keeps theirs');
  await say(w, b, id, 'new one');
  assert.deepEqual((await w.expect(200, a, 'GET', `/v1/conversations/${id}`)).messages.map((m: any) => m.body), ['new one']);

  const c = await w.member('Cara Third'), connectionId = await w.connect(a, c);
  const restrict = async (kind: string) => {
    const act = (await q(`INSERT INTO moderation_actions (subject_user_id, actor_id, action, reason) VALUES ($1,$2,$3,'test reason') RETURNING id`, [a.id, b.id, kind]))[0]!.id;
    await q(`INSERT INTO account_restrictions (user_id, action_id, kind, ends_at) VALUES ($1,$2,$3, CASE WHEN $3::text = 'suspend_temporary' THEN now() + interval '1 day' END)`, [a.id, act, kind]);
  };
  await restrict('suspend_introductions');
  await w.refused(403, 'ACCOUNT_RESTRICTED', a, 'POST', '/v1/conversations', { connectionId });
  assert.equal((await say(w, a, id, 'still allowed in an existing chat')).status, 201);
  await restrict('suspend_temporary');
  assert.equal((await say(w, a, id, 'no')).status, 403);
  assert.equal((await say(w, b, id, 'to a suspended person')).status, 422);
});

test('F: without push the message is kept; with push the notice says nothing private; mute is respected', { skip }, async () => {
  const w = await world();
  const { a, b, id } = await pair(w);
  await q(`DELETE FROM notification_outbox`);
  await say(w, a, id, 'SECRET-body-4411');
  assert.equal((await w.expect(200, b, 'GET', `/v1/conversations/${id}`)).messages.length, 1);
  const rows = await q(`SELECT event_type, payload::text AS payload FROM notification_outbox WHERE recipient_user_id = $1`, [b.id]);
  assert.equal(rows.length, 1); assert.equal(rows[0]!.event_type, 'message_received'); assert.ok(!String(rows[0]!.payload).includes('SECRET'));
  const got: PushMessage[] = [];
  const push = new PushService(await db(), { configured: true, send: async (m) => { got.push(m); return 'sent'; } });
  await push.register(b.id, 'device-token-bbbbbbbbbbbbbbbbbbbbbbbb');
  await push.dispatch();
  assert.equal(got.length, 1); assert.equal(got[0]!.body, 'You have a new message.'); assert.equal(got[0]!.open, 'messages');
  assert.ok(!JSON.stringify(got).includes('SECRET') && !JSON.stringify(got).includes('Aiko'));
  await w.expect(200, b, 'PUT', `/v1/conversations/${id}/mute`, { muted: true });
  await q(`DELETE FROM notification_outbox`);
  await say(w, a, id, 'quiet'); await push.dispatch();
  assert.equal(got.length, 1); assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox`), 0);
});

test('export holds your own words only; deleting the account removes the conversation; metrics carry no text', { skip }, async () => {
  const w = await world();
  const { a, b, id } = await pair(w);
  await say(w, a, id, 'from-aiko-123'); await say(w, b, id, 'from-bruno-456');
  await w.expect(201, a, 'POST', `/v1/conversations/${id}/proposals`, { clientId: randomUUID(), activity: 'study', startsAt: inHours(20), timeZone: 'UTC' });
  const mine = await w.call(a, 'GET', '/v1/account/export');
  assert.equal(mine.status, 200);
  assert.ok(mine.text.includes('from-aiko-123') && !mine.text.includes('from-bruno-456'));
  const names = (await q(`SELECT metric FROM metric_daily ORDER BY metric`)).map((r) => r.metric);
  for (const m of ['conversation_created', 'first_message_sent', 'conversation_reply_received', 'activity_proposed']) assert.ok(names.includes(m), `${m} in ${names.join()}`);
  const admin = await w.staff('Ada Min', 'admin');
  const dash = await w.call(admin, 'GET', '/v1/analytics');
  assert.equal(dash.status, 200, dash.text); assert.ok('started' in (dash.json.analytics ?? dash.json.dashboard ?? dash.json).conversations); assert.ok(!dash.text.includes('from-aiko'));
  await w.expect(200, b, 'POST', '/v1/account/delete', { confirm: 'delete my account', password: 'correct horse battery' });
  for (const t of ['conversations', 'messages', 'activity_proposals', 'conversation_participants']) assert.equal(await num(`SELECT count(*)::int AS n FROM ${t}`), 0, t);
});
