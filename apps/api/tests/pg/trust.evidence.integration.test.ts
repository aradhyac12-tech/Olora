// Phase 4: what another person is shown about a member's evidence follows the member's own switches, and stops at once when the evidence is
// revoked, expired, hidden by its owner or its institution is suspended. Real HTTP routes, real PostgreSQL. Nothing is combined into a score.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';

after(closeDb);

test('evidence on a profile: privacy switches, revocation, expiry and a suspended institution all remove it; strangers never see more than the owner allows', { skip }, async () => {
  const w = await world({ policy: true }); const owner = await w.member('Evi'), viewer = await w.member('Vik'), stranger = await w.member('Sam');
  await w.connect(owner, viewer); // affiliations, like headline and place, are shown to connected people only
  const inst = (await q(`INSERT INTO institutions (name, type) VALUES ('Evidence Test University', 'university') RETURNING id`, []))[0]!.id as string;
  const aff = (await q(`INSERT INTO affiliations (user_id, institution_id, relation, method, status, is_visible, verified_at, expires_at)
    VALUES ($1, $2, 'student', 'admin_confirmation', 'verified', true, now() - interval '2 days', now() + interval '300 days') RETURNING id`, [owner.id, inst]))[0]!.id as string;
  const kinds = async () => ((await w.expect(200, viewer, 'POST', '/v1/discovery/profile', { username: owner.username })).profile.evidence as Array<{ kind: string; at?: string }>).map((e) => e.kind);
  const dated = async () => ((await w.expect(200, viewer, 'POST', '/v1/discovery/profile', { username: owner.username })).profile.evidence as Array<{ kind: string; at?: string }>).filter((e) => e.kind === 'affiliation')[0];
  assert.ok((await kinds()).includes('affiliation'), 'a verified, visible affiliation is shown');
  const shown = await dated(); assert.ok(shown?.at && new Date(shown.at).getTime() < Date.now(), 'its date is the stored verification date, not a made-up one');
  assert.ok(!(await kinds()).includes('contact') && !(await kinds()).includes('identity') && !(await kinds()).includes('community_signal'), 'nothing else is claimed: contact, identity and the community signal each need their own switch');
  const lockedView = (await w.expect(200, stranger, 'POST', '/v1/discovery/profile', { username: owner.username })).profile;
  assert.equal(lockedView.locked, true); assert.ok(!(lockedView.evidence as Array<{ kind: string }>).some((e) => e.kind === 'affiliation'), 'a stranger sees no affiliation, even a visible one');
  // the owner hides it
  await q(`UPDATE affiliations SET is_visible = false WHERE id = $1`, [aff]); assert.ok(!(await kinds()).includes('affiliation'), 'hidden by its owner');
  await q(`UPDATE affiliations SET is_visible = true WHERE id = $1`, [aff]); assert.ok((await kinds()).includes('affiliation'));
  // expired evidence is not shown, even though the row says verified
  await q(`UPDATE affiliations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [aff]); assert.ok(!(await kinds()).includes('affiliation'), 'expired');
  await q(`UPDATE affiliations SET expires_at = now() + interval '1 day' WHERE id = $1`, [aff]); assert.ok((await kinds()).includes('affiliation'));
  // revoked by a reviewer
  await q(`UPDATE affiliations SET status = 'revoked' WHERE id = $1`, [aff]); assert.ok(!(await kinds()).includes('affiliation'), 'revoked');
  await q(`UPDATE affiliations SET status = 'verified' WHERE id = $1`, [aff]); assert.ok((await kinds()).includes('affiliation'));
  await q(`UPDATE institutions SET status = 'suspended' WHERE id = $1`, [inst]); assert.ok(!(await kinds()).includes('affiliation'), 'a suspended institution vouches for nobody');
  await q(`UPDATE institutions SET status = 'approved' WHERE id = $1`, [inst]);
  // the owner's own view lists the same affiliation with its dates, and nobody else's view of "my trust" is reachable
  const mine = (await w.expect(200, owner, 'GET', '/v1/trust')).trust.affiliations[0];
  assert.ok(mine.verifiedAt && mine.expiresAt, 'the owner sees both dates');
  const other = await w.call(viewer, 'GET', '/v1/trust'); assert.equal(other.status, 200);
  assert.ok(!other.text.includes('Evidence Test University'), 'another member’s own trust overview never contains someone else’s affiliation');
});
