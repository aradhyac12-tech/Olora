// Per-connection introduction permission (PUT /v1/connections/:id/permission) versus the account-level accepts_introductions switch. Real HTTP routes, real PostgreSQL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { skip, q, num, DB, closeDb, world } from './trustHarness.ts';

after(closeDb);
const MSG = 'Could you introduce me, please? We both care about the same project.';
async function setup() {
  const w = await world({ policy: true }); const R = await w.member('Rita'), C = await w.member('Connor'), T = await w.member('Tomas'), X = await w.member('Xenia');
  await w.connect(R, C); await w.connect(C, T);
  const rel = async (a: typeof R, b: typeof R) => (await q(`SELECT id FROM relationships WHERE (source_user_id=$1 AND target_user_id=$2) OR (source_user_id=$2 AND target_user_id=$1)`, [a.id, b.id]))[0]!.id as string;
  const rc = await rel(R, C), ct = await rel(C, T);
  const perm = (as: typeof R, id: string, allow: boolean) => w.call(as, 'PUT', `/v1/connections/${id}/permission`, { allowIntroductions: allow });
  const create = (as = R) => w.call(as, 'POST', '/v1/introductions', { connectorId: C.id, targetId: T.id, message: MSG });
  const rows = async () => num(`SELECT count(*)::int AS n FROM introduction_requests`);
  const outbox = async () => num(`SELECT count(*)::int AS n FROM notification_outbox WHERE event_type LIKE 'introduction%'`);
  const status = async (id: string) => (await q(`SELECT permission_status AS p, verification_status AS v, revoked_at AS r FROM relationships WHERE id=$1`, [id]))[0]!;
  return { w, R, C, T, X, rc, ct, perm, create, rows, outbox, status };
}
const refused = (r: { status: number; json: any }) => { assert.ok(r.status >= 400, `expected a refusal, got ${r.status}`); return r.json?.error?.code as string; };

test('A/B: connection-level denial blocks; a grant restores (account switch on)', { skip }, async () => {
  for (const leg of ['rc', 'ct'] as const) {
    const s = await setup(); const owner = leg === 'rc' ? s.R : s.T; const id = s[leg];
    assert.equal((await s.perm(owner, id, false)).status, 200); assert.equal((await s.status(id)).p, 'denied');
    const before = await s.outbox(); assert.equal(refused(await s.create()), 'NOT_ELIGIBLE', `leg ${leg}`);
    assert.equal(await s.rows(), 0, 'no introduction row'); assert.equal(await s.outbox(), before, 'no notification');
    assert.equal((await s.perm(owner, id, true)).status, 200); assert.equal((await s.status(id)).p, 'granted');
    assert.equal((await s.create()).status, 201, `leg ${leg}: granted again, introduction proceeds`);
  }
});

test('C/D: the account switch and the connection switch both have to allow; neither overrides the other', { skip }, async () => {
  const s = await setup();
  await q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [s.C.id]);
  assert.equal((await s.perm(s.R, s.rc, true)).status, 200); assert.equal((await s.perm(s.C, s.rc, true)).status, 200); assert.equal((await s.status(s.rc)).p, 'granted');
  assert.equal(refused(await s.create()), 'NOT_ELIGIBLE', 'C: a relationship grant never overrides the account-level restriction'); assert.equal(await s.rows(), 0);
  await q(`UPDATE users SET accepts_introductions = true WHERE id = $1`, [s.C.id]);
  assert.equal((await s.perm(s.C, s.rc, false)).status, 200);
  assert.equal(refused(await s.create()), 'NOT_ELIGIBLE', 'D: account switch back on, connection still denied: still blocked'); assert.equal(await s.rows(), 0);
  assert.equal((await s.perm(s.C, s.rc, true)).status, 200); assert.equal((await s.create()).status, 201, 'both allow: it proceeds');
});

test('E: only a participant can change their own flag; the other side’s choice is never disclosed', { skip }, async () => {
  const s = await setup();
  // an unrelated account gets the same answer as for an id that does not exist
  const outsider = await s.perm(s.X, s.rc, false); const ghost = await s.perm(s.X, '00000000-0000-4000-8000-000000000000', false);
  assert.equal(outsider.status, 404); assert.deepEqual(outsider.json, ghost.json); assert.equal((await s.status(s.rc)).p, 'granted', 'unchanged');
  const bad = await s.perm(s.R, 'not-a-uuid', false); assert.ok([400, 404].includes(bad.status)); assert.ok(!JSON.stringify(bad.json).match(/relationship|row|sql/i));
  assert.equal((await s.w.call(s.R, 'PUT', `/v1/connections/${s.rc}/permission`, { allowIntroductions: false, userId: s.C.id })).status, 400, 'extra fields (an attempt to set the other side) are rejected');
  // R changes R's flag only: C's own flag is untouched
  await s.perm(s.R, s.rc, false);
  const flags = await q(`SELECT confirming_user_id AS u, allows_traversal AS a FROM relationship_confirmations WHERE relationship_id=$1`, [s.rc]);
  assert.equal(flags.find((f: any) => f.u === s.R.id)!.a, false); assert.equal(flags.find((f: any) => f.u === s.C.id)!.a, true, 'the other participant’s flag did not move');
  // what each side sees: only their own choice, in the response of the change and in later reads
  const mine = JSON.stringify((await s.w.expect(200, s.R, 'GET', `/v1/connections/${s.rc}`)).connection);
  const theirs = (await s.w.expect(200, s.C, 'GET', `/v1/connections/${s.rc}`)).connection;
  assert.equal(theirs.yourPermission, 'granted', 'C sees C’s own choice'); assert.ok(!JSON.stringify(theirs).match(/withheld/), 'C is not told that R withheld');
  const resp = await s.perm(s.C, s.rc, true); assert.equal(resp.status, 200); assert.ok(!JSON.stringify(resp.json).includes('withheld'));
  assert.ok(mine.includes('withheld'), 'R sees R’s own choice');
});

test('F: permission changes never end, confirm or unblock a relationship', { skip }, async () => {
  const s = await setup();
  await s.perm(s.R, s.rc, false); await s.perm(s.R, s.rc, true);
  assert.equal((await s.status(s.rc)).r, null, 'not revoked'); assert.equal((await s.status(s.rc)).v, 'confirmed');
  // an unconfirmed request: granting does not confirm it
  const pend = await s.w.call(s.R, 'POST', '/v1/connections/request', { username: s.X.username, relationshipType: 'acquaintance' });
  assert.ok(pend.status === 200 || pend.status === 201, `request must be created (got ${pend.status} ${pend.text})`);
  const id = pend.json.connection.id as string; const g = await s.perm(s.R, id, true);
  assert.equal(g.status, 200); const st = await s.status(id);
  assert.notEqual(st.v, 'confirmed', 'granting does not confirm'); assert.notEqual(st.p, 'granted', 'and grants nothing until both confirm');
  // revoked connections stay ineligible, and cannot be given permission back
  await s.w.expect(200, s.C, 'POST', `/v1/connections/${s.ct}/revoke`, {});
  assert.notEqual((await s.status(s.ct)).r, null, 'revoked');
  const late = await s.perm(s.T, s.ct, true); assert.equal(late.status, 409, 'a revoked connection cannot be re-granted'); assert.notEqual((await s.status(s.ct)).r, null);
  assert.equal(refused(await s.create()), 'NOT_ELIGIBLE'); assert.equal(await s.rows(), 0);
  // blocks and restrictions are not bypassed by a grant
  const b = await setup(); await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2)`, [b.T.id, b.R.id]);
  await b.perm(b.R, b.rc, true); await b.perm(b.C, b.ct, true); assert.equal(refused(await b.create()), 'NOT_ELIGIBLE', 'blocked target');
  const r = await setup(); const a = (await q(`INSERT INTO moderation_actions (subject_user_id, action, reason) VALUES ($1, 'suspend_permanent', 'test fixture reason') RETURNING id`, [r.C.id]))[0]!.id;
  await q(`INSERT INTO account_restrictions (user_id, action_id, kind, ends_at) VALUES ($1, $2, 'suspend_permanent', NULL)`, [r.C.id, a]); await r.perm(r.R, r.rc, true);
  assert.equal(refused(await r.create()), 'NOT_ELIGIBLE', 'suspended connector'); assert.equal(await r.rows(), 0);
});

test('G: concurrency — a denial or revocation that holds the relationship lock is honoured by an introduction that was already waiting', { skip }, async () => {
  const pool = new pg.Pool({ connectionString: DB, max: 4 });
  try {
    for (const change of ['deny', 'revoke'] as const) {
      const s = await setup(); const c1 = await pool.connect();
      await c1.query('BEGIN'); await c1.query(`SELECT id FROM relationships WHERE id = $1 FOR UPDATE`, [s.rc]); // same lock setPermission/revoke take
      const pending = s.create(); await new Promise((r) => setTimeout(r, 400)); // the introduction is now waiting on the lock
      assert.equal(await s.rows(), 0, 'nothing created while the lock is held');
      if (change === 'deny') await c1.query(`UPDATE relationships SET permission_status = 'denied' WHERE id = $1`, [s.rc]); else await c1.query(`UPDATE relationships SET revoked_at = now(), ended_reason = 'revoked' WHERE id = $1`, [s.rc]);
      await c1.query('COMMIT'); c1.release();
      const res = await pending; assert.equal(refused(res), 'NOT_ELIGIBLE', `${change}: the waiting introduction must see the committed change`); assert.equal(await s.rows(), 0);
    }
  } finally { await pool.end(); }
});

test('G2: concurrency — racing real permission changes with introduction creation never leaves a usable denied relationship', { skip }, async () => {
  for (let round = 0; round < 12; round++) {
    const s = await setup();
    const [p, i1, i2] = await Promise.all([s.perm(s.R, s.rc, false), s.create(), s.create()]);
    assert.equal(p.status, 200); const made = [i1, i2].filter((x) => x.status === 201).length;
    assert.ok(made <= 1, `round ${round}: never two open requests`); assert.equal(await s.rows(), made, 'rows match successful responses');
    assert.equal((await s.status(s.rc)).p, 'denied', 'the denial committed');
    // whatever the interleaving, once the denial is committed no further introduction can use it
    const extra = await s.w.call(s.R, 'POST', '/v1/introductions', { connectorId: s.C.id, targetId: s.T.id, message: MSG + ' again' }); assert.ok(extra.status >= 400); assert.equal(await s.rows(), made);
    if (made === 1) { const id = (await q(`SELECT id FROM introduction_requests`))[0]!.id; const t = await s.w.call(s.C, 'POST', `/v1/introductions/${id}/transitions`, { action: 'connector_accept' }); assert.ok(t.status >= 400 || t.status === 200); }
  }
});
