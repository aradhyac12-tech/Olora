// Phase 2 (final readiness): every evidence kind follows its owner's own switch, differs between a connected viewer and a stranger, disappears when revoked
// or expired, and is not reachable through another profile or discovery endpoint. Fixtures are written in SQL by the test; nothing is invented by the product.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world } from './trustHarness.ts';

after(closeDb);
type Ev = { kind: string; at?: string };
const IDENT = 'Identity checked by a reviewer', MAIL = 'Email confirmed', COMM = 'Has mutually confirmed connections', GROUP = 'Evidence Privacy Club';

test('contact, identity and community evidence follow their switches; stranger vs connected; expiry and revocation remove it; no side door', { skip }, async () => {
  const w = await world({ policy: true });
  const owner = await w.member('Opal'), friend = await w.member('Finn'), stranger = await w.member('Stella'), other = await w.member('Orla');
  await w.connect(owner, friend);
  const profile = async (viewer: typeof owner) => (await w.expect(200, viewer, 'POST', '/v1/discovery/profile', { username: owner.username })).profile as { evidence: Ev[]; locked: boolean };
  const kinds = async (viewer: typeof owner) => (await profile(viewer)).evidence.map((e) => e.kind);
  const set = (col: string, v: boolean) => q(`UPDATE users SET ${col} = $2 WHERE id = $1`, [owner.id, v]);

  // fixtures: a confirmed email (the account address), a live identity check, a visible community membership
  await q(`INSERT INTO contact_verifications (user_id, channel, value_hash, method) SELECT id, 'email', encode(sha256(convert_to(email, 'UTF8')), 'hex'), 'email_code' FROM users WHERE id = $1 ON CONFLICT DO NOTHING`, [owner.id]);
  await q(`INSERT INTO identity_checks (user_id, status, method, checks, verified_name, verified_at, decided_at, expires_at)
    SELECT id, 'verified', 'live_video_document_check', ARRAY['document_viewed_live','person_matches_document','name_matches_profile'], display_name, now() - interval '3 days', now() - interval '3 days', now() + interval '100 days' FROM users WHERE id = $1
    ON CONFLICT (user_id) DO UPDATE SET status='verified', expires_at = now() + interval '100 days', verified_at = now() - interval '3 days'`, [owner.id]);
  const comm = (await q(`INSERT INTO communities (name, type, description, status, join_method) VALUES ($1, 'local_community', 'A community for this privacy test', 'approved', 'open') RETURNING id`, [GROUP]))[0]!.id as string;
  await q(`INSERT INTO community_members (community_id, user_id, status, show_membership, joined_at) VALUES ($1, $2, 'active', false, now())`, [comm, owner.id]);

  // 1. everything is off by default: nothing about contact, identity, community or the signal is shown to anyone
  for (const v of [friend, stranger]) { const k = await kinds(v); for (const x of ['contact', 'identity', 'community', 'community_signal']) assert.ok(!k.includes(x), `${x} is off by default`); }

  // 2. contact: on -> connected viewer AND stranger see it (it is one of the two kinds a locked profile may show); off -> gone
  await set('show_contact_verified', true);
  assert.ok((await kinds(friend)).includes('contact')); const sLock = await profile(stranger); assert.equal(sLock.locked, true); assert.ok(sLock.evidence.some((e) => e.kind === 'contact'));
  await set('show_contact_verified', false); assert.ok(!(await kinds(friend)).includes('contact') && !(await kinds(stranger)).includes('contact'));

  // 3. identity: on -> shown with the stored verification date; off -> gone; expired / revoked -> gone even though the switch is on
  await set('show_identity_check', true);
  const idEv = (await profile(friend)).evidence.find((e) => e.kind === 'identity'); assert.ok(idEv?.at && new Date(idEv.at).getTime() < Date.now(), 'dated by the stored verification time');
  assert.ok((await kinds(stranger)).includes('identity'), 'identity is one of the two kinds a locked profile may show');
  await set('show_identity_check', false); assert.ok(!(await kinds(friend)).includes('identity'));
  await set('show_identity_check', true);
  await q(`UPDATE identity_checks SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [owner.id]); assert.ok(!(await kinds(friend)).includes('identity'), 'expired identity check');
  await q(`UPDATE identity_checks SET expires_at = now() + interval '100 days' WHERE user_id = $1`, [owner.id]); assert.ok((await kinds(friend)).includes('identity'));
  await q(`UPDATE identity_checks SET status = 'revoked' WHERE user_id = $1`, [owner.id]); assert.ok(!(await kinds(friend)).includes('identity'), 'revoked identity check');
  await q(`UPDATE identity_checks SET status = 'verified' WHERE user_id = $1`, [owner.id]);

  // 4. community membership: needs its own per-community switch, hidden from strangers, gone when the community is suspended or the member left
  assert.ok(!(await kinds(friend)).includes('community'));
  await q(`UPDATE community_members SET show_membership = true WHERE community_id = $1 AND user_id = $2`, [comm, owner.id]);
  assert.ok((await kinds(friend)).includes('community')); assert.ok(!(await kinds(stranger)).includes('community'), 'a stranger sees no community');
  await q(`UPDATE communities SET status = 'suspended' WHERE id = $1`, [comm]); assert.ok(!(await kinds(friend)).includes('community'), 'suspended community');
  await q(`UPDATE communities SET status = 'approved' WHERE id = $1`, [comm]);
  await q(`UPDATE community_members SET status = 'left' WHERE community_id = $1 AND user_id = $2`, [comm, owner.id]); assert.ok(!(await kinds(friend)).includes('community'), 'left the community');
  await q(`UPDATE community_members SET status = 'active' WHERE community_id = $1 AND user_id = $2`, [comm, owner.id]);

  // 5. community signal: opt-in only; connected viewer only; carries the "does not prove" wording and no count
  assert.ok(!(await kinds(friend)).includes('community_signal'));
  await set('show_trust_count', true);
  assert.ok(!(await kinds(friend)).includes('community_signal'), 'opted in, but the only counterpart is new and unverified: the signal is not invented');
  await q(`INSERT INTO contact_verifications (user_id, channel, value_hash, method) SELECT id, 'email', encode(sha256(convert_to(email, 'UTF8')), 'hex'), 'email_code' FROM users WHERE id = $1 ON CONFLICT DO NOTHING`, [friend.id]);
  await q(`UPDATE users SET created_at = now() - interval '30 days' WHERE id = $1`, [friend.id]);
  const sig = (await profile(friend)).evidence.find((e) => e.kind === 'community_signal') as (Ev & { detail?: string }) | undefined;
  assert.ok(sig, 'shown once the owner opts in'); assert.match(sig!.detail ?? '', /does not prove who this person is/); assert.ok(!(await kinds(stranger)).includes('community_signal'));
  await set('show_trust_count', false); assert.ok(!(await kinds(friend)).includes('community_signal'));

  // 6. no composite score anywhere in a profile
  await set('show_contact_verified', true); await set('show_identity_check', true); await set('show_trust_count', true);
  const full = JSON.stringify((await w.expect(200, friend, 'POST', '/v1/discovery/profile', { username: owner.username })).profile);
  assert.ok(!/"(score|trustScore|rating|rank)"/i.test(full), 'no composite trust score field');

  // 7. every switch off again: no alternative endpoint may reveal the hidden evidence or the owner's private contact data
  await set('show_contact_verified', false); await set('show_identity_check', false); await set('show_trust_count', false);
  await q(`UPDATE community_members SET show_membership = false WHERE community_id = $1 AND user_id = $2`, [comm, owner.id]);
  const leakWords = [IDENT, MAIL, COMM, GROUP, owner.email];
  const bodies: string[] = [];
  const grab = async (v: typeof owner, m: 'GET' | 'POST', path: string, body?: unknown) => { const r = await w.call(v, m, path, body); assert.equal(r.status, 200, `${path} must answer (a 404 would prove nothing)`); bodies.push(r.text); };
  for (const v of [friend, stranger, other]) {
    await grab(v, 'POST', '/v1/discovery/profile', { username: owner.username });
    await grab(v, 'POST', '/v1/discovery/search', { query: 'Opal' });
    await grab(v, 'POST', '/v1/discover/directory', {});
    await grab(v, 'POST', '/v1/discover/directory', { q: 'Opal' });
    await grab(v, 'GET', `/v1/search?targetId=${owner.id}`);
  }
  for (const b of bodies) for (const word of leakWords) assert.ok(!b.includes(word), `hidden evidence "${word}" leaked through another endpoint`);

  // 8. the owner's own overview is theirs alone: another member's overview shows none of the owner's fixtures
  await set('show_contact_verified', true);
  const mine = (await w.call(owner, 'GET', '/v1/trust')).text; const theirs = (await w.call(other, 'GET', '/v1/trust')).text;
  assert.ok(mine.includes('verified') && !theirs.includes(owner.email) && !theirs.includes(GROUP), 'another member’s overview never contains the owner’s evidence');
});
