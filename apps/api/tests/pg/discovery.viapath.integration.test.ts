// The per-request "via" set must be exactly the set the original per-row VIA_PATH test accepts, including blocks, inactive and introduction-averse middle members, and revoked or denied links.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';
import { VIA_PATH, VIA_SET } from '../../src/discovery/opportunities.ts';

after(closeDb);
test('VIA_SET equals VIA_PATH for every user, across blocks, suspended / introduction-averse middle people, denied and revoked links', { skip }, async () => {
  const w = await world({ policy: true }); const me = await w.member('Vera'); const ms: any[] = [];
  const mids: any[] = [await w.member('M1'), await w.member('M2'), await w.member('M3'), await w.member('M4'), await w.member('M5'), await w.member('M6')];
  const far: any[] = []; for (let i = 0; i < 8; i++) far.push(await w.member('F' + i));
  for (const m of mids) await w.connect(me, m);
  const link = async (m: any, f: any) => w.connect(m, f);
  await link(mids[0], far[0]); await link(mids[0], far[1]); await link(mids[1], far[1]); await link(mids[1], far[2]); await link(mids[2], far[3]); await link(mids[3], far[4]); await link(mids[4], far[5]); await link(mids[5], far[6]); await link(mids[5], far[7]);
  await q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [mids[1].id]);          // averse middle: far[2] unreachable, far[1] still via M1
  await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [mids[2].id]);            // inactive middle
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2)`, [mids[3].id, far[4].id]); // block between middle and far
  await q(`UPDATE relationships SET permission_status = 'denied' WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1)`, [mids[4].id, far[5].id]); // denied link
  await q(`UPDATE relationships SET revoked_at = now(), ended_reason = 'revoked' WHERE (source_user_id = $1 AND target_user_id = $2) OR (source_user_id = $2 AND target_user_id = $1)`, [mids[5].id, far[7].id]);
  for (const viewer of [me, mids[0], far[1]] as any[]) {
    const oldSet = (await q(`SELECT u.id FROM users u WHERE u.id <> $1 AND ${VIA_PATH} ORDER BY 1`, [viewer.id])).map((r: any) => r.id);
    const newSet = (await q(`WITH ${VIA_SET} SELECT u.id FROM users u WHERE u.id <> $1 AND u.id IN (SELECT id FROM via) ORDER BY 1`, [viewer.id])).map((r: any) => r.id);
    assert.deepEqual(newSet, oldSet, `same set for ${viewer.name}`);
    if (viewer === me) { assert.ok(oldSet.length >= 3, 'the scenario really has reachable people'); assert.ok(!oldSet.includes(far[2].id) && !oldSet.includes(far[3].id) && !oldSet.includes(far[4].id) && !oldSet.includes(far[5].id) && !oldSet.includes(far[7].id), 'and unreachable ones'); }
  }
});
