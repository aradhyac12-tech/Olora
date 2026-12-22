// The ten real-world situations an introduction must survive, end to end through the real HTTP routes on a real database.
// Written before the redesign: 1b, 2b and 5 failed on the previous code (a request stayed on screen and in the count after a block).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';
after(closeDb);
const restrict = async (id: string, kind: string) => { const m = await q(`INSERT INTO moderation_actions (subject_user_id, action, reason) VALUES ($1, $2, 'test fixture reason') RETURNING id`, [id, kind]); await q(`INSERT INTO account_restrictions (user_id, action_id, kind) VALUES ($1,$2,$3)`, [id, m[0]!.id, kind]); };
async function three() {
  const w = await world({ policy: true }); const R = await w.member('Rita Requester'), C = await w.member('Connor Middle'), T = await w.member('Tomas Target');
  await w.connect(R, C); await w.connect(C, T);
  const ask = (as = R, via = C, to = T, key?: string) => w.call(as, 'POST', '/v1/introductions', { connectorId: via.id, targetUsername: to.username, message: 'I would like to meet you.' }, key ? { 'idempotency-key': key } : undefined);
  const act = (as: typeof R, id: string, action: string) => w.call(as, 'POST', `/v1/introductions/${id}/transitions`, { action });
  const open = async () => { const r = await ask(); assert.equal(r.status, 201, r.text); return r.json.introduction.id as string; };
  const sees = async (m: typeof R, id: string) => ((await w.expect(200, m, 'GET', '/v1/introductions?limit=50')).introductions as Array<{ id: string }>).some((i) => i.id === id);
  const waiting = async (m: typeof R) => (await w.expect(200, m, 'GET', '/v1/notifications')).waiting.introductions as number;
  const block = (a: typeof R, b: typeof R) => q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [a.id, b.id]);
  const state = async (id: string) => (await q(`SELECT status FROM introduction_requests WHERE id = $1`, [id]))[0]!.status as string;
  return { w, R, C, T, ask, act, open, sees, waiting, block, state };
}

test('1: the mutual person blocks the asker: nothing can move, it leaves their screen and count, and the asker is not told', { skip }, async () => {
  const { w, R, C, act, open, sees, waiting, block, state } = await three(); const id = await open(); assert.equal(await waiting(C), 1);
  await block(C, R);
  assert.equal((await act(C, id, 'connector_accept')).json.error.code, 'NOT_ELIGIBLE'); assert.equal(await state(id), 'pending_connector');
  assert.equal(await sees(C, id), false, '1b: gone from the list of the person who blocked'); assert.equal(await waiting(C), 0, '1b: and no longer counted as waiting');
  assert.equal((await w.call(C, 'GET', `/v1/introductions/${id}`)).status, 404);
  assert.equal(await sees(R, id), true, 'the asker still sees their own request, exactly as if it were simply unanswered');
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE recipient_user_id = $1 AND request_id = $2`, [R.id, id]), 0, 'and no notice hints at the block');
});

test('2: the target and the mutual person fall out before or after the first yes', { skip }, async () => {
  const a = await three(); let id = await a.open(); await a.block(a.T, a.C);
  assert.equal((await a.act(a.C, id, 'connector_accept')).json.error.code, 'NOT_ELIGIBLE'); assert.equal(await a.state(id), 'pending_connector'); assert.equal(await a.sees(a.T, id), false, 'the target never hears of it');
  const b = await three(); id = await b.open(); assert.equal((await b.act(b.C, id, 'connector_accept')).status, 200); assert.equal(await b.waiting(b.T), 1); await b.block(b.T, b.C);
  assert.equal((await b.act(b.T, id, 'target_accept')).json.error?.code, 'NOT_ELIGIBLE'); assert.equal(await b.sees(b.T, id), false, '2b'); assert.equal(await b.waiting(b.T), 0, '2b');
});

test('3 and 4: a connection removed, or a target who stops being findable, stops the yes; saying no still works', { skip }, async () => {
  const a = await three(); let id = await a.open();
  await q(`UPDATE relationships SET revoked_at = now(), ended_reason = 'ended', ended_by = $1 WHERE revoked_at IS NULL AND (source_user_id IN ($1,$2) AND target_user_id IN ($1,$2))`, [a.C.id, a.T.id]).catch(() => q(`UPDATE relationships SET revoked_at = now() WHERE revoked_at IS NULL AND (source_user_id IN ($1,$2) AND target_user_id IN ($1,$2))`, [a.C.id, a.T.id]));
  assert.equal((await a.act(a.C, id, 'connector_accept')).json.error.code, 'NOT_ELIGIBLE'); assert.equal((await a.act(a.C, id, 'connector_decline')).status, 200);
  const b = await three(); id = await b.open(); await q(`UPDATE users SET discoverable = false WHERE id = $1`, [b.T.id]);
  assert.equal((await b.act(b.C, id, 'connector_accept')).json.error.code, 'NOT_ELIGIBLE', 'nobody is contacted who has just asked not to be found'); assert.equal((await b.act(b.R, id, 'requester_cancel')).status, 200);
});

test('5: a target who may not take part in introductions is not offered, and cannot be asked for', { skip }, async () => {
  const { w, R, T, ask } = await three();
  await restrict(T.id, 'suspend_introductions');
  assert.equal((await ask()).json.error.code, 'NOT_ELIGIBLE');
  const t = await w.expect(200, R, 'GET', '/v1/network/tree'); assert.equal(t.destinations.length, 0, 'so the network must not show a way that is always refused');
});

test('6 and 7: many requests at once, and one button pressed many times, make exactly one request', { skip }, async () => {
  const a = await three(); const all = await Promise.all(Array.from({ length: 8 }, () => a.ask()));
  assert.equal(all.filter((r) => r.status === 201).length, 1); assert.ok(all.filter((r) => r.status !== 201).every((r) => r.json.error.code === 'DUPLICATE_OPEN'));
  const b = await three(); const same = await Promise.all(Array.from({ length: 6 }, () => b.ask(b.R, b.C, b.T, 'one-press-many-taps')));
  assert.equal(new Set(same.filter((r) => r.status < 300).map((r) => r.json.introduction.id)).size, 1); assert.equal(await num(`SELECT count(*)::int AS n FROM introduction_requests WHERE requester_id = $1`, [b.R.id]), 1);
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE recipient_user_id = $1 AND request_id IS NOT NULL`, [b.C.id]), 1, 'and one notice');
});

test('8: a declined request cannot be sent again right away, and the answer does not say who declined', { skip }, async () => {
  const { R, C, T, w, ask, act, open } = await three(); const id = await open(); await act(C, id, 'connector_decline');
  const again = await ask(); assert.equal(again.json.error.code, 'COOLDOWN'); assert.deepEqual(Object.keys(again.json.error), ['code']);
  const mine = await w.expect(200, R, 'GET', `/v1/introductions/${id}`); assert.ok(!/declinedBy|decided_by|actor/i.test(JSON.stringify(mine))); assert.equal((await w.call(T, 'GET', `/v1/introductions/${id}`)).status, 404);
});

test('9: opening an old notice shows the truth of now, or nothing at all', { skip }, async () => {
  const { w, R, C, act, open } = await three(); const id = await open(); await act(R, id, 'requester_cancel');
  assert.equal((await w.expect(200, C, 'GET', `/v1/introductions/${id}`)).introduction.status, 'cancelled'); assert.equal((await act(C, id, 'connector_accept')).json.error.code, 'INVALID_STATE');
});

test('10: the answer is lost on the way: repeating the same send returns the same request', { skip }, async () => {
  const { R, C, T, ask } = await three(); const a = await ask(R, C, T, 'lost-connection-1'), b = await ask(R, C, T, 'lost-connection-1');
  assert.equal(a.json.introduction.id, b.json.introduction.id); assert.equal(await num(`SELECT count(*)::int AS n FROM introduction_requests WHERE requester_id = $1`, [R.id]), 1);
});

test('nobody answers: after seven days it is shown as closed, the asker is told once, and it no longer stands in the way', { skip }, async () => {
  const { w, R, C, T, ask, act, open, waiting } = await three(); const id = await open();
  await q(`ALTER TABLE introduction_requests DISABLE TRIGGER USER`); try { await q(`UPDATE introduction_requests SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE id = $1`, [id]); } finally { await q(`ALTER TABLE introduction_requests ENABLE TRIGGER USER`); }
  assert.equal((await w.expect(200, R, 'GET', `/v1/introductions/${id}`)).introduction.status, 'expired', 'told as it is, before anything has swept'); assert.equal((await w.expect(200, R, 'POST', '/v1/introductions/people', {})).people[0].latest.state, 'expired'); assert.equal(await waiting(C), 0);
  const again = await ask(R, C, T); assert.equal(again.status, 201, again.text); assert.equal((await q(`SELECT status FROM introduction_requests WHERE id = $1`, [id]))[0]!.status, 'expired');
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE request_id = $1 AND event_type = 'introduction_expired' AND recipient_user_id = $2`, [id, R.id]), 1); assert.equal((await act(C, id, 'connector_accept')).json.error.code, 'INVALID_STATE');
});
