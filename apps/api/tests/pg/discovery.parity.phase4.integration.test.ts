// Phase 4: ONE excluded person, asked about through EVERY discovery surface, in every exclusion state. The same person must not leak through a different endpoint, and the answer
// about an excluded account must be indistinguishable from the answer about an account that does not exist. Real routes, real PostgreSQL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world, type Member, type World } from './trustHarness.ts';
after(closeDb);

type State = 'blocked_by_viewer' | 'blocks_viewer' | 'suspended' | 'restricted_profile' | 'discovery_off';
const STATES: State[] = ['blocked_by_viewer', 'blocks_viewer', 'suspended', 'restricted_profile', 'discovery_off'];
async function apply(w: World, s: State, v: Member, t: Member, staff: Member) {
  if (s === 'blocked_by_viewer') await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [v.id, t.id]);
  else if (s === 'blocks_viewer') await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [t.id, v.id]);
  else if (s === 'discovery_off') await q(`UPDATE users SET discoverable = false WHERE id = $1`, [t.id]);
  else { const kind = s === 'suspended' ? 'suspend_temporary' : 'restrict_profile'; const a = (await q(`INSERT INTO moderation_actions (subject_user_id, action, reason) VALUES ($1, $2, 'test fixture reason') RETURNING id`, [t.id, kind]))[0]!.id; await q(`INSERT INTO account_restrictions (user_id, action_id, kind, ends_at) VALUES ($1, $2, $3, $4)`, [t.id, a, kind, kind === 'suspend_temporary' ? new Date(Date.now() + 86_400_000) : null]); void staff; }
}
const surfaces = (w: World, v: Member, t: Member) => ({
  byUsername: () => w.call(v, 'POST', '/v1/search/by-username', { username: t.username }),
  profile: () => w.call(v, 'POST', '/v1/discovery/profile', { username: t.username }),
  nameSearch: () => w.call(v, 'POST', '/v1/discovery/search', { query: t.name }),
  suggestions: () => w.call(v, 'POST', '/v1/discover/people', {}),
  directory: () => w.call(v, 'POST', '/v1/discover/directory', {}),
  explore: () => w.call(v, 'GET', '/v1/network/explore'),
  exploreVia: (hub: Member) => w.call(v, 'GET', `/v1/network/explore?via=${encodeURIComponent(hub.username)}`),
  insights: () => w.call(v, 'GET', '/v1/insights/network'),
});

for (const state of STATES) {
  test(`parity [${state}]: the excluded person is absent from every surface, including second-degree explore, and lookups look like "no such person"`, { skip }, async () => {
    const w = await world({ policy: true, findable: true }); const v = await w.member('Viewer Vera'), hub = await w.member('Hub Hana'), t = await w.member('Target Tolga'), staff = await w.staff('Mod', 'moderator');
    await w.connect(v, hub); await w.connect(hub, t);
    const ghost = { name: 'Nobody Nowhere', username: 'nobody_nowhere_zz' } as Member;
    // baseline: before exclusion Tolga IS reachable (so the absence below means something)
    const before = await surfaces(w, v, t).exploreVia(hub); assert.ok(JSON.stringify(before.json).includes(t.username) || JSON.stringify(before.json).includes('Target Tolga'), 'sanity: visible before the exclusion');
    await apply(w, state, v, t, staff);
    const s = surfaces(w, v, t);
    for (const [name, call] of Object.entries({ ...s, exploreVia: () => s.exploreVia(hub) })) {
      const r = await call(); const text = JSON.stringify(r.json);
      assert.ok(!text.includes(t.username) && !text.includes('Target Tolga') && !text.includes(t.id), `${state}: ${name} leaked the excluded person: ${text.slice(0, 200)}`);
    }
    // enumeration: asking for the excluded account gives the SAME status and body shape as asking for an account that never existed
    for (const [name, mk] of [['byUsername', (m: Member) => w.call(v, 'POST', '/v1/search/by-username', { username: m.username })], ['profile', (m: Member) => w.call(v, 'POST', '/v1/discovery/profile', { username: m.username })]] as const) {
      const a = await mk(t), b = await mk(ghost);
      const norm = (x: { status: number; json: unknown }) => JSON.stringify([x.status, JSON.parse(JSON.stringify(x.json).replaceAll(t.username, 'U').replaceAll(ghost.username, 'U'))]);
      assert.equal(norm(a), norm(b), `${state}: ${name} distinguishes an excluded account from a missing one`);
    }
  });
}

// Concurrent privacy changes. Each discovery answer is produced by ONE statement against one snapshot, so a request that races a privacy change returns either the old or the new truth,
// never an error and never a half state; and once the change has been acknowledged, NO later request on ANY surface may show the person (read-your-writes).
test('concurrent block / discovery-off / suspension while profile, search, suggestions and explore are being requested: no errors, and nothing leaks after the change is acknowledged', { skip }, async () => {
  const w = await world({ policy: true, findable: true });
  for (const change of ['block', 'discovery_off', 'suspend'] as const) {
    const v = await w.member(`Viewer ${change}`), hub = await w.member(`Hub ${change}`), t = await w.member(`Target ${change}`), staff = await w.staff(`Mod ${change}`, 'moderator');
    await w.connect(v, hub); await w.connect(hub, t); const direct = change === 'block' ? await w.connect(v, t) : null; const s = surfaces(w, v, t);
    const burst = () => Promise.all([s.profile(), s.nameSearch(), s.suggestions(), s.explore(), s.byUsername(), s.exploreVia(hub)]);
    const racing = burst();
    const apply2 = change === 'block' ? w.call(v, 'POST', '/v1/blocks', { subject: { connectionId: direct! } }).then((r) => { assert.equal(r.status, 201, 'the block itself goes through the real route: ' + JSON.stringify(r.json)); }) : apply(w, change === 'discovery_off' ? 'discovery_off' : 'suspended', v, t, staff);
    const [during] = await Promise.all([racing, apply2]);
    for (const r of during) assert.ok(r.status < 500, `${change}: a request racing the change failed with ${r.status}`);
    for (const r of await burst()) { assert.ok(r.status < 500); const text = JSON.stringify(r.json); assert.ok(!text.includes(t.username) && !text.includes(`Target ${change}`), `${change}: leaked after the change was acknowledged: ${text.slice(0, 160)}`); }
  }
});
