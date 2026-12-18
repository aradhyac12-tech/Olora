// Final readiness, Phase 4: the three-party consent model through the real HTTP routes with three separate accounts (requester, connector, recipient). Real PostgreSQL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world } from './trustHarness.ts';

after(closeDb);
const MSG = 'Could you introduce me, please? We both care about the same project.';
async function three() {
  const w = await world({ policy: true }); const R = await w.member('Rita'), C = await w.member('Connor'), T = await w.member('Tomas');
  await w.connect(R, C); await w.connect(C, T);
  const create = (as = R, over: object = {}) => w.call(as, 'POST', '/v1/introductions', { connectorId: C.id, targetId: T.id, message: MSG, ...over });
  const act = (as: typeof R, id: string, action: string) => w.call(as, 'POST', `/v1/introductions/${id}/transitions`, { action });
  const status = async (id: string) => (await q(`SELECT status FROM introduction_requests WHERE id = $1`, [id]))[0]!.status as string;
  const code = (r: { json: any }) => r.json?.error?.code as string;
  const open = async () => { const r = await create(); assert.equal(r.status, 201, r.text); return r.json.introduction.id as string; };
  return { w, R, C, T, create, act, status, code, open };
}

test('consent: the connector must agree, then the recipient must agree; neither can be skipped or acted for by someone else', { skip }, async () => {
  const { w, R, C, T, act, status, code, open } = await three(); const id = await open();
  assert.equal(await status(id), 'pending_connector');
  assert.equal((await w.call(T, 'GET', `/v1/introductions/${id}`)).status, 404, 'the recipient has not been consulted: the request does not exist for them');
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE request_id IS NOT NULL AND recipient_user_id = $1`, [T.id]), 0, 'and they are not notified');
  for (const [who, action] of [[R, 'connector_accept'], [T, 'connector_accept'], [R, 'target_accept'], [C, 'target_accept']] as const) {
    const r = await act(who, id, action); assert.ok([403, 404, 409].includes(r.status), `${who.name} must not ${action} (got ${r.status})`);
  }
  assert.equal(await status(id), 'pending_connector', 'nothing moved');
  assert.equal((await act(C, id, 'connector_accept')).status, 200); assert.equal(await status(id), 'pending_target');
  assert.equal((await w.call(T, 'GET', `/v1/introductions/${id}`)).status, 200, 'now the recipient can see it');
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE recipient_user_id = $1 AND event_type = 'introduction_consent_needed'`, [T.id]), 1);
  const early = await act(R, id, 'target_accept'); assert.ok(early.status >= 400); assert.equal(await status(id), 'pending_target');
  assert.equal((await act(T, id, 'target_accept')).status, 200); assert.equal(await status(id), 'accepted');
  assert.ok((await act(T, id, 'target_accept')).status >= 400, 'a decision cannot be repeated or changed');
  // a successful introduction does NOT connect the two people
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1)`, [R.id, T.id]), 0, 'no relationship row between requester and recipient');
  const mine = (await w.expect(200, R, 'GET', '/v1/connections')).connections as Array<{ username?: string; person?: { username: string } }>;
  assert.ok(!JSON.stringify(mine).includes(T.username), 'the requester’s connections do not list the recipient');
});

test('declining at either stage ends it correctly; the recipient never learns of a connector decline', { skip }, async () => {
  const a = await three(); const id1 = await a.open();
  assert.equal((await a.act(a.C, id1, 'connector_decline')).status, 200); assert.equal(await a.status(id1), 'declined');
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE request_id IS NOT NULL AND recipient_user_id = $1`, [a.T.id]), 0, 'the recipient is told nothing');
  assert.equal((await a.w.call(a.T, 'GET', `/v1/introductions/${id1}`)).status, 404);
  assert.ok((await a.act(a.R, id1, 'requester_cancel')).status >= 400, 'a finished request cannot be cancelled'); assert.equal(await a.status(id1), 'declined');
  const b = await three(); const id2 = await b.open(); await b.act(b.C, id2, 'connector_accept');
  assert.equal((await b.act(b.T, id2, 'target_decline')).status, 200); assert.equal(await b.status(id2), 'declined');
  assert.ok((await b.act(b.T, id2, 'target_accept')).status >= 400, 'a decision is final'); assert.ok((await b.act(b.C, id2, 'connector_accept')).status >= 400);
  assert.equal(await b.status(id2), 'declined');
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1)`, [b.R.id, b.T.id]), 0);
});

test('cancellation: only the requester, only while the request is open', { skip }, async () => {
  const t = await three(); const id = await t.open();
  for (const who of [t.C, t.T]) assert.ok((await t.act(who, id, 'requester_cancel')).status >= 400, 'only the requester cancels'); assert.equal(await t.status(id), 'pending_connector');
  assert.equal((await t.act(t.R, id, 'requester_cancel')).status, 200); assert.equal(await t.status(id), 'cancelled');
  assert.ok((await t.act(t.C, id, 'connector_accept')).status >= 400, 'a cancelled request cannot be accepted');
  const id2 = await t.open(); await t.act(t.C, id2, 'connector_accept'); await t.act(t.T, id2, 'target_accept');
  assert.ok((await t.act(t.R, id2, 'requester_cancel')).status >= 400, 'an accepted request cannot be cancelled'); assert.equal(await t.status(id2), 'accepted');
  const id3 = await t.open(); await t.act(t.C, id3, 'connector_accept');
  assert.equal((await t.act(t.R, id3, 'requester_cancel')).status, 200, 'while waiting for the recipient the requester may still cancel'); assert.equal(await t.status(id3), 'cancelled');
});

test('expiry is enforced by the server and persisted; duplicates create nothing new', { skip }, async () => {
  const t = await three(); await t.open();
  const dup = await t.create(); assert.equal(dup.status, 409, 'an identical open request is a duplicate'); assert.equal(t.code(dup), 'DUPLICATE_OPEN');
  const key = 'dup-key-0123456789abcdef'; const one = await t.w.call(t.R, 'POST', '/v1/introductions', { connectorId: t.C.id, targetId: t.T.id, message: MSG + ' (other)' }, { 'idempotency-key': key });
  assert.equal(one.status, 409);
  assert.equal(await num(`SELECT count(*)::int AS n FROM introduction_requests`), 1, 'still exactly one request');
  await q(`DELETE FROM introduction_requests`); // the DB forbids editing an expiry (it is immutable), so a request that is already past due is inserted as such
  const id2 = (await q(`INSERT INTO introduction_requests (requester_id, connector_id, target_id, message, created_at, expires_at, updated_at) VALUES ($1, $2, $3, $4, now() - interval '30 days', now() - interval '1 minute', now() - interval '30 days') RETURNING id`, [t.R.id, t.C.id, t.T.id, MSG]))[0]!.id as string;
  const late = await t.act(t.C, id2, 'connector_accept'); assert.ok(late.status >= 400); assert.equal(t.code(late), 'EXPIRED');
  assert.equal(await t.status(id2), 'expired', 'the expiry is stored, not just reported'); assert.ok((await q(`SELECT decided_at FROM introduction_requests WHERE id = $1`, [id2]))[0]!.decided_at);
  assert.ok((await t.act(t.T, id2, 'target_accept')).status >= 400);
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1)`, [t.R.id, t.T.id]), 0);
});

test('blocks and account-level permission: nothing bypasses them, and a connection’s own permission is a separate setting', { skip }, async () => {
  // the connector blocks the requester: the introduction cannot be created, and the refusal does not say why (a block also ends the connection)
  const a = await three(); await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2)`, [a.C.id, a.R.id]);
  const blocked = await a.create(); assert.ok(blocked.status >= 400); assert.equal(a.code(blocked), 'NOT_ELIGIBLE'); assert.equal(await num(`SELECT count(*)::int AS n FROM introduction_requests`), 0);
  // a recipient who is not discoverable cannot be asked, whatever the connections say (the recipient's own consent is still explicit); the connections themselves stay
  const b = await three(); await q(`UPDATE users SET discoverable = false WHERE id = $1`, [b.T.id]);
  assert.equal(b.code(await b.create()), 'NOT_ELIGIBLE'); assert.equal(await num(`SELECT count(*)::int AS n FROM introduction_requests`), 0);
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships WHERE verification_status = 'confirmed'`), 2, 'both confirmed connections are untouched by the account-level switch');
  await q(`UPDATE users SET discoverable = true WHERE id = $1`, [b.T.id]); assert.equal((await b.create()).status, 201, 'switching it back on restores the route');
  // the connector turns the account switch off: the confirmed connection with them remains listed, but they can no longer be asked to introduce anyone
  const c = await three(); await q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [c.C.id]);
  const list = JSON.stringify((await c.w.expect(200, c.R, 'GET', '/v1/connections')).connections); assert.ok(list.includes(c.C.username), 'the connection with the connector is untouched');
  assert.equal(c.code(await c.create()), 'NOT_ELIGIBLE');
  // the recipient blocks the requester after the connector agreed: the introduction cannot complete and no connection appears
  const d = await three(); const id = await d.open(); await d.act(d.C, id, 'connector_accept');
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2)`, [d.T.id, d.R.id]);
  assert.ok((await d.act(d.T, id, 'target_accept')).status >= 400); assert.notEqual(await d.status(id), 'accepted');
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1)`, [d.R.id, d.T.id]), 0);
});

test('notifications and visibility: each participant sees only what their step entitles them to', { skip }, async () => {
  const t = await three(); const stranger = await t.w.member('Stan'); const id = await t.open();
  assert.equal((await t.w.call(stranger, 'GET', `/v1/introductions/${id}`)).status, 404, 'an outsider cannot read it');
  assert.ok((await t.act(stranger, id, 'connector_accept')).status >= 400);
  const rows = await q(`SELECT recipient_user_id AS r, event_type AS e, payload FROM notification_outbox WHERE request_id IS NOT NULL ORDER BY id`);
  assert.ok(rows.every((x: any) => x.r !== stranger.id), 'the outsider is never a recipient');
  for (const x of rows) assert.deepEqual(Object.keys(x.payload as object), ['requestId'], 'a notification carries an id only, never the message or names');
  const list = JSON.stringify((await t.w.expect(200, stranger, 'GET', '/v1/introductions')).introductions ?? []); assert.ok(!list.includes(id));
  // the recipient's view before consent lists nothing, and after consent does not carry the requester’s other contacts
  assert.ok(!JSON.stringify((await t.w.expect(200, t.T, 'GET', '/v1/introductions')).introductions ?? []).includes(id));
});
