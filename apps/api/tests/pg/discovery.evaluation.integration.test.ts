// Phase 4: recommendation evaluation on a synthetic world in the real test database. Prints metrics; asserts the hard invariants.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';

after(closeDb);
const find = (w: any, who: any, body: object = {}) => w.expect(200, who, 'POST', '/v1/discover/people', body).then((r: any) => r.result);

test('evaluation: coverage, duplicates, exposure spread, diversity and zero privacy violations', { skip }, async () => {
  const w = await world(); const N = 16; const ms: any[] = [];
  for (let i = 0; i < N; i++) ms.push(await w.member('Eval' + i));
  const bad = new Set<string>(); // never allowed to appear for ms[0]
  await q(`UPDATE users SET discoverable = false WHERE id = ANY($1::uuid[])`, [[ms[1].id, ms[2].id]]); bad.add(ms[1].username).add(ms[2].username);
  await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [ms[3].id]); bad.add(ms[3].username);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1, $2)`, [ms[4].id, ms[0].id]); bad.add(ms[4].username);
  await w.connect(ms[0], ms[5]); bad.add(ms[5].username);
  const me = ms[0], eligible = N - 1 - bad.size; // everyone but me and the excluded
  const seen = new Map<string, number>(); let dups = 0, violations = 0, rounds = 0;
  for (let r = 0; r < 4; r++) {
    const got = await find(w, me, { limit: 4 }); rounds++;
    const names: string[] = [...got.people, ...got.discoverable].map((p: any) => p.username);
    if (new Set(names).size !== names.length) dups++;
    for (const n of names) { seen.set(n, (seen.get(n) ?? 0) + 1); if (bad.has(n) || n === me.username) violations++; }
  }
  const coverage = seen.size / eligible, counts = [...seen.values()], spread = Math.max(...counts) - Math.min(...counts);
  console.log(`EVAL eligible=${eligible} coverage=${coverage.toFixed(2)} duplicateRounds=${dups}/${rounds} exposureSpread=${spread} privacyViolations=${violations}`);
  assert.equal(violations, 0); assert.equal(dups, 0);
  assert.equal(coverage, 1, 'every eligible member is surfaced within four rounds of four');
  assert.ok(spread <= 1, 'exposure is spread evenly');
});
