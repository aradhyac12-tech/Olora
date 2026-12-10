// Invitations, off-network introductions, communities and graph integrity: real app, real PostgreSQL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { skip, q, num, closeDb, world, type Member, type World } from './trustHarness.ts';

after(closeDb);
const edges = () => num(`SELECT count(*)::int AS n FROM relationships`);
const trusted = () => num(`SELECT count(*)::int AS n FROM wcim_trusted_relationships`);
const users = () => num(`SELECT count(*)::int AS n FROM users`);
const link = async (w: World, owner: Member, body: object = {}) => (await w.expect(201, owner, 'POST', '/v1/invites', body)).invite;
const redeem = (w: World, who: Member, token: string, more: object = {}) => w.call(who, 'POST', '/v1/invites/redeem', { token, decision: 'accept', ...more });
const gone = async (w: World, token: string) => (await w.call(null, 'POST', '/v1/invites/preview', { token }));

// ------------------------------------------------------------------------------------------------ invitation links
test('invites: the token is random and stored only as a hash; anonymous preview shows only the sender; accepting makes a PENDING connection and attributes the new member', { skip }, async () => {
  const w = await world(); const ina = await w.member('Ina');
  const l = await link(w, ina);
  assert.match(l.token, /^[A-Za-z0-9_-]{43}$/); assert.equal(l.paths.web, `#/join/${l.token}`);
  const rows = await q(`SELECT * FROM invite_links`);
  assert.ok(!JSON.stringify(rows).includes(l.token)); assert.equal(rows[0]!.token_hash, createHash('sha256').update(l.token).digest('hex'));
  assert.ok(!(await w.call(ina, 'GET', '/v1/invites')).text.includes(l.token), 'shown once');
  const p = (await w.expect(200, null, 'POST', '/v1/invites/preview', { token: l.token })).invite;
  assert.deepEqual(Object.keys(p).sort(), ['expiresAt', 'invitedBy', 'kind', 'ownLink', 'requestedBy', 'yourResponse']);
  assert.ok(!JSON.stringify(p).includes(ina.id) && !JSON.stringify(p).includes(ina.email));
  const nia = await w.member('Nia');
  const r = await redeem(w, nia, l.token); assert.equal(r.status, 200, r.text); assert.deepEqual(r.json.result, { outcome: 'accepted', connection: 'pending' });
  assert.deepEqual([await edges(), await trusted()], [1, 0], 'opening a link never creates trust on its own');
  const [mine] = (await w.expect(200, ina, 'GET', '/v1/invites')).invites;
  assert.deepEqual([mine.status, mine.useCount, mine.joinedAsNewMember], ['used', 1, 1]);
  // replay by the same person is idempotent; the opposite answer is refused; nobody else can use a spent link
  assert.equal((await redeem(w, nia, l.token)).status, 200);
  assert.equal((await redeem(w, nia, l.token, { decision: 'decline' })).status, 409);
  assert.equal(await num(`SELECT use_count AS n FROM invite_links`), 1);
  const other = await w.member('Omar'); assert.equal((await redeem(w, other, l.token)).status, 404);
  assert.equal(await edges(), 1);
});

test('invites: expired, revoked, unknown, blocked and suspended-owner links all give one identical answer; own link and tampering are refused', { skip }, async () => {
  const w = await world(); const ina = await w.member('Ina'), nia = await w.member('Nia');
  const expired = await link(w, ina), revoked = await link(w, ina), blocked = await link(w, ina), live = await link(w, ina);
  await q(`UPDATE invite_links SET created_at = now() - interval '10 days', expires_at = now() - interval '1 second' WHERE id = $1`, [expired.id]).catch(async () => {
    // the immutability guard forbids editing a link's lifetime, even for tests: create the expired row under a disabled trigger
    await q(`ALTER TABLE invite_links DISABLE TRIGGER USER`);
    await q(`UPDATE invite_links SET created_at = now() - interval '10 days', expires_at = now() - interval '1 second' WHERE id = $1`, [expired.id]);
    await q(`ALTER TABLE invite_links ENABLE TRIGGER USER`);
  });
  await w.refused(404, 'NOT_FOUND', nia, 'POST', `/v1/invites/${revoked.id}/revoke`, {});
  await w.expect(200, ina, 'POST', `/v1/invites/${revoked.id}/revoke`, {});
  const unknown = 'A'.repeat(43);
  const answers = new Set<string>();
  for (const t of [expired.token, revoked.token, unknown]) { const r = await gone(w, t); answers.add(`${r.status} ${r.text}`); assert.equal((await redeem(w, nia, t)).status, 404); }
  assert.deepEqual([...answers], ['404 {"error":{"code":"NOT_FOUND"}}']);
  assert.equal((await redeem(w, ina, live.token)).status, 409, 'own link');
  assert.equal((await w.call(null, 'POST', '/v1/invites/preview', { token: 'short' })).status, 404, 'malformed tokens look like any other dead link');
  assert.equal((await w.call(null, 'POST', '/v1/invites/redeem', { token: live.token, decision: 'accept' })).status, 401, 'accepting needs an account');
  await w.expect(201, ina, 'POST', '/v1/blocks', { subject: { username: nia.username } }).catch(async () => { await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [ina.id, nia.id]); });
  assert.equal((await redeem(w, nia, blocked.token)).status, 404);
  const omar = await w.member('Omar');
  await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [ina.id]);
  assert.equal((await redeem(w, omar, live.token)).status, 404);
  assert.equal(await edges(), 0);
});

test('invites: declining records the answer without spending the link; "I do not know them" connects nothing; quotas apply', { skip }, async () => {
  const w = await world(); const ina = await w.member('Ina'), nia = await w.member('Nia'), omar = await w.member('Omar');
  const l = await link(w, ina);
  assert.equal((await redeem(w, nia, l.token, { decision: 'decline' })).json.result.outcome, 'declined');
  assert.deepEqual((await redeem(w, omar, l.token, { knowsInviter: false })).json.result, { outcome: 'accepted', connection: 'none' });
  assert.equal(await edges(), 0);
  for (let i = 0; i < 10; i++) await link(w, nia);
  await w.refused(429, 'QUOTA_EXCEEDED', nia, 'POST', '/v1/invites', {});
  await w.refused(400, 'INVALID_INPUT', nia, 'POST', '/v1/invites', { maxUses: 500 });
});

test('invites: concurrent redemption of a single-use link has exactly one winner', { skip }, async () => {
  const w = await world(); const ina = await w.member('Ina');
  const people = []; for (const n of ['Ana', 'Ben', 'Cal', 'Dee']) people.push(await w.member(n));
  const l = await link(w, ina);
  const results = await Promise.all(people.map((p) => redeem(w, p, l.token)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 404, 404, 404]);
  assert.equal(await edges(), 1);
});

// ------------------------------------------------------------------------------------------------ off-network introductions
async function setup(w: World) {
  const arjun = await w.member('Arjun'), priya = await w.member('Priya');
  const rel = await w.connect(arjun, priya);
  const options = (await w.expect(200, arjun, 'GET', '/v1/offnet/connectors')).connectors;
  return { arjun, priya, rel, options };
}
const ask = (w: World, who: Member, connectionId: string, more: object = {}) => w.call(who, 'POST', '/v1/offnet', { connectionId, targetName: 'Rahul Sharma', targetContext: 'Works on solar inverters in Pune', message: 'I would like advice on inverter testing.', ...more });
const views = async (w: World, who: Member) => (await w.expect(200, who, 'GET', '/v1/offnet')).offnet;

test('off-network journey: request -> connector accepts -> private link -> Rahul registers and accepts -> connections confirmed -> normal introduction', { skip }, async () => {
  const w = await world(); const { arjun, priya, rel, options } = await setup(w);
  assert.deepEqual(options.map((o: any) => [o.connectionId, o.displayName]), [[rel, 'Priya']]);
  assert.ok(!JSON.stringify(options).includes(priya.id));
  const before = await users();
  const made = await ask(w, arjun, rel); assert.equal(made.status, 201, made.text);
  const id = made.json.offnet.id as string;
  assert.equal(await users(), before, 'no account or profile is created for a non-member');
  assert.equal((await q(`SELECT count(*)::int AS n FROM invite_links`))[0]!.n, 0, 'nothing is sent automatically');
  await w.refused(404, 'NOT_FOUND', arjun, 'POST', `/v1/offnet/${id}/respond`, { decision: 'accept' });
  await w.refused(409, 'INVALID_STATE', priya, 'POST', `/v1/offnet/${id}/invite`, {});
  await w.expect(200, priya, 'POST', `/v1/offnet/${id}/respond`, { decision: 'accept' });
  await w.refused(404, 'NOT_FOUND', arjun, 'POST', `/v1/offnet/${id}/invite`, {});
  const first = (await w.expect(201, priya, 'POST', `/v1/offnet/${id}/invite`, {})).invite;
  const second = (await w.expect(201, priya, 'POST', `/v1/offnet/${id}/invite`, {})).invite;
  assert.equal((await gone(w, first.token)).status, 404, 'a new link replaces the old one');
  const seen = (await views(w, arjun)).requests[0];
  assert.deepEqual([seen.status, seen.linkActive], ['connector_accepted', false]);
  assert.ok(!JSON.stringify(await views(w, arjun)).includes(second.token));
  const anon = await gone(w, second.token);
  assert.equal(anon.json.invite.invitedBy, 'Priya');
  assert.ok(!anon.text.includes('Arjun') && !anon.text.includes('inverter') && !anon.text.includes('Rahul'), 'an anonymous holder learns only who sent it');

  const rahul = await w.member('Rahul', { discoverable: false, accepts: true });
  assert.equal((await w.expect(200, rahul, 'POST', '/v1/invites/preview', { token: second.token })).invite.requestedBy, 'Arjun');
  const r = await redeem(w, rahul, second.token, { knowsInviter: true, relationshipType: 'colleague' });
  assert.deepEqual(r.json.result, { outcome: 'accepted', connection: 'pending' }, r.text);
  assert.equal((await q(`SELECT discoverable FROM users WHERE id=$1`, [rahul.id]))[0]!.discoverable, false, 'discoverability is never switched on for them');
  await w.refused(422, 'NOT_ELIGIBLE', arjun, 'POST', `/v1/offnet/${id}/introduce`, {}); // Rahul <-> Priya not yet mutually confirmed
  const pending = (await q(`SELECT id FROM relationships WHERE verification_status <> 'confirmed'`))[0]!.id as string;
  await w.expect(200, priya, 'POST', `/v1/connections/${pending}/confirm`);
  await w.refused(404, 'NOT_FOUND', priya, 'POST', `/v1/offnet/${id}/introduce`, {});
  await w.refused(422, 'NOT_ELIGIBLE', arjun, 'POST', `/v1/offnet/${id}/introduce`, {}); // still private: only Rahul can change that
  await w.expect(200, rahul, 'PUT', '/v1/privacy', { discoverable: true });
  const two = await Promise.all([w.call(arjun, 'POST', `/v1/offnet/${id}/introduce`, {}), w.call(arjun, 'POST', `/v1/offnet/${id}/introduce`, {})]);
  assert.ok(two.some((x) => x.status === 201), two.map((x) => x.text).join());
  assert.equal(await num(`SELECT count(*)::int AS n FROM introduction_requests`), 1);
  const intro = (await q(`SELECT id, status FROM introduction_requests`))[0]!;
  // the connector and the target each decide again, through the unchanged state machine
  await w.expect(200, priya, 'POST', `/v1/introductions/${intro.id}/transitions`, { action: 'connector_accept' });
  await w.expect(200, rahul, 'POST', `/v1/introductions/${intro.id}/transitions`, { action: 'target_accept' });
  assert.equal((await views(w, arjun)).requests[0].status, 'introduced');

  // successful introduction = BOTH sides say it connected the right people
  await w.refused(404, 'NOT_FOUND', priya, 'PUT', `/v1/introductions/${intro.id}/outcome`, { outcome: 'connected' });
  await w.expect(200, arjun, 'PUT', `/v1/introductions/${intro.id}/outcome`, { outcome: 'connected' });
  const analyst = await w.staff('Ana', 'analyst');
  const dash = async () => (await w.expect(200, analyst, 'GET', '/v1/analytics')).analytics;
  assert.equal((await dash()).successfulIntroductions, 0);
  await w.expect(200, rahul, 'PUT', `/v1/introductions/${intro.id}/outcome`, { outcome: 'connected' });
  const d = await dash();
  assert.equal(d.successfulIntroductions, '<5'); assert.equal(d.counts.membersFromInvitations, '<5'); assert.equal(d.rates.acceptancePercent, null, 'no percentages from tiny samples');
  for (const m of [arjun, priya, rahul]) assert.ok(!JSON.stringify(d).includes(m.id) && !JSON.stringify(d).includes(m.name));
  await w.refused(404, 'NOT_FOUND', arjun, 'GET', '/v1/analytics');
});

test('off-network: only your own confirmed, willing connections; contact details refused; connector decline closes it with a cooldown; others see nothing', { skip }, async () => {
  const w = await world(); const { arjun, priya, rel } = await setup(w);
  const zed = await w.member('Zed'), yui = await w.member('Yui');
  const foreign = await w.connect(zed, yui);
  assert.equal((await ask(w, arjun, foreign)).status, 422, "someone else's connection");
  for (const bad of [{ targetName: 'rahul@gmail.com' }, { targetContext: 'call +91 98765 43210' }]) assert.equal((await ask(w, arjun, rel, bad)).status, 400);
  await w.expect(200, priya, 'PUT', '/v1/trust/privacy', { allowOffnetRequests: false });
  assert.equal((await w.expect(200, arjun, 'GET', '/v1/offnet/connectors')).connectors.length, 0);
  assert.equal((await ask(w, arjun, rel)).status, 422);
  await w.expect(200, priya, 'PUT', '/v1/trust/privacy', { allowOffnetRequests: true });
  const id = (await ask(w, arjun, rel)).json.offnet.id as string;
  assert.equal((await ask(w, arjun, rel)).json.error.code, 'DUPLICATE_OPEN');
  assert.deepEqual((await views(w, zed)).requests, []);
  for (const p of ['respond', 'invite', 'cancel', 'introduce']) assert.equal((await w.call(zed, 'POST', `/v1/offnet/${id}/${p}`, p === 'respond' ? { decision: 'accept' } : {})).status, 404, p);
  await w.expect(200, priya, 'POST', `/v1/offnet/${id}/respond`, { decision: 'decline' });
  await w.refused(409, 'INVALID_STATE', priya, 'POST', `/v1/offnet/${id}/respond`, { decision: 'accept' });
  const again = await ask(w, arjun, rel, { targetName: '  rahul   SHARMA ' });
  assert.deepEqual([again.status, again.json.error.code], [429, 'COOLDOWN']);
  assert.ok(!JSON.stringify(await q(`SELECT key FROM rate_limit_buckets`)).toLowerCase().includes('rahul'));
});

test('off-network: the invited person can refuse without an account; their name and context are erased and the link dies', { skip }, async () => {
  const w = await world(); const { arjun, priya, rel } = await setup(w);
  const id = (await ask(w, arjun, rel)).json.offnet.id as string;
  await w.expect(200, priya, 'POST', `/v1/offnet/${id}/respond`, { decision: 'accept' });
  const l = (await w.expect(201, priya, 'POST', `/v1/offnet/${id}/invite`, {})).invite;
  await w.expect(200, null, 'POST', '/v1/invites/decline', { token: l.token });
  assert.equal((await gone(w, l.token)).status, 404);
  const row = (await q(`SELECT status, target_name, target_context, message FROM offnet_requests`))[0]!;
  assert.deepEqual(row, { status: 'target_declined', target_name: null, target_context: null, message: null });
  await w.refused(409, 'INVALID_STATE', priya, 'POST', `/v1/offnet/${id}/invite`, {});
  assert.equal(await num(`SELECT count(*)::int AS n FROM introduction_requests`), 0);
});

test('off-network: a member who declines, a revoked link, cancellation, expiry, a block and the three-link limit all stop it', { skip }, async () => {
  const w = await world(); const { arjun, priya, rel } = await setup(w);
  const start = async (name: string) => { const id = (await ask(w, arjun, rel, { targetName: name })).json.offnet.id as string; await w.expect(200, priya, 'POST', `/v1/offnet/${id}/respond`, { decision: 'accept' });
    return { id, token: (await w.expect(201, priya, 'POST', `/v1/offnet/${id}/invite`, {})).invite.token as string }; };
  const a = await start('Person One'); const rahul = await w.member('Rahul');
  assert.equal((await redeem(w, rahul, a.token, { decision: 'decline' })).status, 200);
  assert.equal((await q(`SELECT status FROM offnet_requests WHERE id=$1`, [a.id]))[0]!.status, 'target_declined');
  const b = await start('Person Two');
  await w.expect(200, priya, 'POST', `/v1/offnet/${b.id}/revoke-invite`, {}); assert.equal((await gone(w, b.token)).status, 404);
  await w.expect(201, priya, 'POST', `/v1/offnet/${b.id}/invite`, {}); await w.expect(201, priya, 'POST', `/v1/offnet/${b.id}/invite`, {});
  await w.refused(429, 'QUOTA_EXCEEDED', priya, 'POST', `/v1/offnet/${b.id}/invite`, {});
  const c = await start('Person Three'); await w.expect(200, arjun, 'POST', `/v1/offnet/${c.id}/cancel`, {}); assert.equal((await gone(w, c.token)).status, 404);
  const d = await start('Person Four');
  await q(`ALTER TABLE offnet_requests DISABLE TRIGGER USER`); await q(`UPDATE offnet_requests SET created_at = now() - interval '31 days', expires_at = now() - interval '1 minute' WHERE id = $1`, [d.id]); await q(`ALTER TABLE offnet_requests ENABLE TRIGGER USER`);
  assert.equal((await gone(w, d.token)).status, 404);
  assert.equal((await views(w, arjun)).requests.find((x: any) => x.id === d.id).status, 'expired');
  const e = await start('Person Five');
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [priya.id, arjun.id]);
  assert.equal((await views(w, arjun)).requests.some((x: any) => x.id === e.id), false);
  assert.equal((await redeem(w, await w.member('Neel'), e.token)).status, 404);
});

test('off-network: revoking the connection after acceptance stops the introduction', { skip }, async () => {
  const w = await world(); const { arjun, priya, rel } = await setup(w);
  const id = (await ask(w, arjun, rel)).json.offnet.id as string;
  await w.expect(200, priya, 'POST', `/v1/offnet/${id}/respond`, { decision: 'accept' });
  const l = (await w.expect(201, priya, 'POST', `/v1/offnet/${id}/invite`, {})).invite;
  const rahul = await w.member('Rahul'); await redeem(w, rahul, l.token, { knowsInviter: true, relationshipType: 'colleague' });
  const pending = (await q(`SELECT id FROM relationships WHERE verification_status <> 'confirmed'`))[0]!.id as string;
  await w.expect(200, priya, 'POST', `/v1/connections/${pending}/confirm`);
  await w.expect(200, priya, 'POST', `/v1/connections/${rel}/revoke`, {});
  await w.refused(422, 'NOT_ELIGIBLE', arjun, 'POST', `/v1/offnet/${id}/introduce`, {});
  assert.equal(await num(`SELECT count(*)::int AS n FROM introduction_requests`), 0);
});

// ------------------------------------------------------------------------------------------------ communities and the graph
test('communities: approval by staff, join methods, no edges, no routes, no directory, thresholded counts, admin limits', { skip }, async () => {
  const w = await world(); const staff = await w.staff('Ada', 'admin'), owner = await w.member('Olu'), a = await w.member('Asha'), b = await w.member('Bela');
  const make = async (name: string, joinMethod: string, more: object = {}) => (await w.expect(201, owner, 'POST', '/v1/communities', { name, type: 'university', description: 'A place for alumni and students.', joinMethod, ...more })).result;
  const open = await make('Open Hall', 'open', { memberCountVisible: true });
  assert.deepEqual([open.community.status, open.community.verified], ['pending', false]);
  await w.refused(404, 'NOT_FOUND', a, 'POST', `/v1/communities/${open.community.id}/join`, {});
  await w.refused(404, 'NOT_FOUND', owner, 'POST', `/v1/review/communities/${open.community.id}/decision`, { status: 'approved', verified: true });
  await w.expect(200, staff, 'POST', `/v1/review/communities/${open.community.id}/decision`, { status: 'approved', verified: false });
  await w.expect(200, a, 'POST', `/v1/communities/${open.community.id}/join`, {});
  await w.expect(200, b, 'POST', `/v1/communities/${open.community.id}/join`, {});
  assert.deepEqual([await edges(), await trusted()], [0, 0], 'membership creates no relationship');
  const route = (await w.expect(200, a, 'POST', '/v1/discovery/profile', { username: b.username })).profile;
  assert.equal(route.route, 'none'); assert.equal(route.existing, 'none');
  const listed = (await w.expect(200, a, 'GET', '/v1/communities')).communities[0];
  assert.equal(listed.approximateMembers, null, 'below the threshold');
  assert.ok(!JSON.stringify(listed).includes('Bela'));
  await w.refused(404, 'NOT_FOUND', a, 'GET', `/v1/communities/${open.community.id}/manage`);
  const manage = (await w.expect(200, owner, 'GET', `/v1/communities/${open.community.id}/manage`)).manage;
  assert.deepEqual(manage.visibleMembers.map((m: any) => m.displayName), ['Olu'], 'members who did not opt in are not listed, even to the administrator');
  assert.ok(!JSON.stringify(manage).includes(a.id));
  for (let i = 0; i < 10; i++) await w.expect(200, await w.member(`Mem${i}`), 'POST', `/v1/communities/${open.community.id}/join`, {});
  assert.equal((await w.expect(200, a, 'GET', '/v1/communities')).communities[0].approximateMembers, 15);
  await w.refused(409, 'INVALID_STATE', owner, 'POST', `/v1/communities/${open.community.id}/leave`, {});

  const coded = await make('Code Club', 'code');
  await w.expect(200, staff, 'POST', `/v1/review/communities/${coded.community.id}/decision`, { status: 'approved', verified: true });
  await w.refused(422, 'CODE_INVALID', a, 'POST', `/v1/communities/${coded.community.id}/join`, {});
  await w.expect(200, a, 'POST', `/v1/communities/${coded.community.id}/join`, { code: coded.joinCode });
  const rotated = (await w.expect(200, owner, 'PATCH', `/v1/communities/${coded.community.id}`, { rotateCode: true })).result.joinCode;
  await w.refused(422, 'CODE_INVALID', b, 'POST', `/v1/communities/${coded.community.id}/join`, { code: coded.joinCode });
  await w.expect(200, b, 'POST', `/v1/communities/${coded.community.id}/join`, { code: rotated });

  const gated = await make('Approval Society', 'approval');
  await w.expect(200, staff, 'POST', `/v1/review/communities/${gated.community.id}/decision`, { status: 'approved', verified: false });
  assert.equal((await w.expect(200, b, 'POST', `/v1/communities/${gated.community.id}/join`, {})).community.membership.status, 'pending');
  const ref = (await w.expect(200, owner, 'GET', `/v1/communities/${gated.community.id}/manage`)).manage.pending[0].memberRef;
  await w.expect(200, owner, 'POST', `/v1/communities/${gated.community.id}/members`, { memberRef: ref, decision: 'approve' });
  await w.expect(200, owner, 'POST', `/v1/communities/${gated.community.id}/members`, { memberRef: ref, decision: 'remove' });
  await w.refused(403, 'FORBIDDEN', b, 'POST', `/v1/communities/${gated.community.id}/join`, {});
  await w.refused(409, 'INVALID_STATE', b, 'POST', `/v1/communities/${gated.community.id}/leave`, {});
});

test('communities: an administrator appoints a listed member; no demoting each other; the last one cannot step down', { skip }, async () => {
  const w = await world(); const staff = await w.staff('Ada', 'admin'), owner = await w.member('Olu'), a = await w.member('Asha'), hidden = await w.member('Hira'), c = await w.member('Chen');
  const id = (await w.expect(201, owner, 'POST', '/v1/communities', { name: 'Admins Club', type: 'university', description: 'A place for alumni and students.', joinMethod: 'open' })).result.community.id;
  await w.expect(200, staff, 'POST', `/v1/review/communities/${id}/decision`, { status: 'approved', verified: false });
  for (const [m, show] of [[a, true], [hidden, false], [c, true]] as const) await w.expect(200, m, 'POST', `/v1/communities/${id}/join`, { showMembership: show });
  const manage = async (as = owner) => (await w.expect(200, as, 'GET', `/v1/communities/${id}/manage`)).manage;
  const ref = async (username: string) => (await manage()).visibleMembers.find((p: { username: string }) => p.username === username).memberRef;
  const aRef = await ref(a.username), cRef = await ref(c.username), ownerRef = await ref(owner.username);
  const decide = `/v1/communities/${id}/members`, down = `/v1/communities/${id}/step-down`;
  await w.refused(409, 'INVALID_STATE', owner, 'POST', down, {});
  await w.refused(404, 'NOT_FOUND', a, 'POST', decide, { memberRef: cRef, decision: 'make_admin' });
  // an unlisted member cannot be appointed, even with a computed reference
  const hiddenRef = (await q(`SELECT encode(sha256(convert_to($1::text || ':' || $2::text, 'UTF8')), 'hex') AS r`, [id, hidden.id]))[0]!.r;
  await w.refused(409, 'INVALID_STATE', owner, 'POST', decide, { memberRef: hiddenRef, decision: 'make_admin' });
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [c.id, owner.id]);
  await w.refused(422, 'NOT_ELIGIBLE', owner, 'POST', decide, { memberRef: cRef, decision: 'make_admin' });
  await w.expect(200, owner, 'POST', decide, { memberRef: aRef, decision: 'make_admin' });
  assert.equal((await manage(a)).visibleMembers.filter((p: { role: string }) => p.role === 'admin').length, 2);
  await w.refused(403, 'FORBIDDEN', a, 'POST', decide, { memberRef: ownerRef, decision: 'remove' });
  await w.refused(403, 'FORBIDDEN', owner, 'POST', decide, { memberRef: aRef, decision: 'make_admin' });
  // both stepping down at once: exactly one succeeds, so the community keeps an administrator
  const both = await Promise.all([w.call(owner, 'POST', down, {}), w.call(a, 'POST', down, {})]);
  assert.deepEqual(both.map((r) => r.status === 200).sort(), [false, true]);
  assert.equal(await num(`SELECT count(*)::int AS n FROM community_members WHERE community_id = $1 AND role = 'admin' AND status = 'active'`, [id]), 1);
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE subject_id = $1 AND event_type IN ('community_admin_appointed','community_admin_stepped_down')`, [id]), 2);
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships`), 0);
});

test('communities: only an institution administrator may tie a community to it; affiliation joining needs a live confirmation', { skip }, async () => {
  const w = await world(); const staff = await w.staff('Ada', 'admin'), owner = await w.member('Olu'), a = await w.member('Asha');
  const inst = (await w.expect(201, staff, 'POST', '/v1/institutions', { name: 'North University', type: 'university', domains: ['north.edu'] })).institution.id;
  const body = { name: 'North Alumni', type: 'alumni_network', description: 'Alumni of North University.', joinMethod: 'affiliation', institutionId: inst };
  await w.refused(422, 'NOT_ELIGIBLE', owner, 'POST', '/v1/communities', body);
  await w.expect(200, staff, 'PUT', `/v1/institutions/${inst}/admins`, { username: owner.username, admin: true });
  const id = (await w.expect(201, owner, 'POST', '/v1/communities', body)).result.community.id;
  await w.expect(200, staff, 'POST', `/v1/review/communities/${id}/decision`, { status: 'approved', verified: true });
  await w.refused(422, 'NOT_ELIGIBLE', a, 'POST', `/v1/communities/${id}/join`, {});
  await w.expect(201, a, 'POST', '/v1/affiliations/email/start', { institutionId: inst, email: 'asha@north.edu' });
  await w.expect(200, a, 'POST', '/v1/affiliations/email/verify', { code: w.lastCode('asha@north.edu') });
  await w.expect(200, a, 'POST', `/v1/communities/${id}/join`, {});
});

test('discovery: name search works by default and a private profile opts out, never auto-selects, explains itself, hides contact data and strangers\' connections', { skip }, async () => {
  const w = await world(); const viewer = await w.member('Vik'), mid = await w.member('Meera'), far = await w.member('Farid');
  const r1 = await w.member('Rahul Sharma'), r2 = await w.member('Rahul Sharma');
  await w.connect(viewer, mid); await w.connect(mid, r1); await w.connect(far, r2);
  const search = async () => (await w.expect(200, viewer, 'POST', '/v1/discovery/search', { query: 'rahul sharma' })).search;
  assert.equal((await search()).results.length, 2, 'name search works by default');
  await w.expect(200, r2, 'PUT', '/v1/trust/privacy', { findableByName: false });
  assert.equal((await search()).results.length, 1, 'a private profile is not found by name');
  await w.expect(200, r2, 'PUT', '/v1/trust/privacy', { findableByName: true });
  await w.expect(200, r1, 'PATCH', '/v1/profile', { headline: 'Inverter engineer', distinguishingNote: 'The one from Pune' });
  const found = await search();
  assert.equal(found.results.length, 2); assert.equal(found.results[0].username, r1.username, 'the reachable one ranks first');
  assert.ok(found.results[0].reasons.length > 0);
  const pick = (r: any) => [r.route, r.mutuals, r.emailConfirmed, r.identityChecked];
  assert.deepEqual(found.results.map(pick), [['available', 0, false, false], ['none', 0, false, false]], 'a route is shown; nothing unshared is claimed');
  const raw = JSON.stringify(found);
  for (const secret of [r1.id, r2.id, r1.email, r2.email, 'Farid']) assert.ok(!raw.includes(secret), secret);
  const card = (await w.expect(200, viewer, 'POST', '/v1/discovery/profile', { username: r1.username })).profile;
  assert.deepEqual([card.similarNames, card.route, card.distinguishingNote], [1, 'available', null]); assert.equal(card.locked, true, 'a stranger sees a locked profile');
  assert.ok(!JSON.stringify(card).includes('Meera'), 'mutual names only when the target shows them');
  await w.expect(200, r1, 'PUT', '/v1/trust/privacy', { showMutualConnections: true });
  assert.equal((await search()).results[0].mutuals, 1, 'counted only once the person shows people you both know');
  await w.expect(200, r1, 'PUT', '/v1/trust/privacy', { showContactVerified: true });
  assert.equal((await search()).results[0].emailConfirmed, (await num(`SELECT count(*)::int AS n FROM contact_verifications WHERE user_id = $1`, [r1.id])) > 0);
  const direct = (await w.expect(200, viewer, 'POST', '/v1/discovery/profile', { username: mid.username })).profile;
  assert.equal(direct.route, 'direct');
  await w.expect(200, viewer, 'POST', '/v1/discovery/confirm', { username: r1.username });
  await w.expect(200, viewer, 'POST', '/v1/discovery/confirm', { username: r1.username });
  assert.equal(await num(`SELECT coalesce(sum(n),0)::int AS n FROM metric_daily WHERE metric='discovery_confirmed'`), 1);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [r1.id, viewer.id]);
  assert.equal((await search()).results.length, 1);
  await w.refused(404, 'NOT_FOUND', viewer, 'POST', '/v1/discovery/profile', { username: r1.username });
  await w.refused(400, 'INVALID_INPUT', viewer, 'POST', '/v1/discovery/search', { query: 'ra' });
});

test('onboarding: every step reflects real rows, nothing is ticked for the person', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha');
  const get = async () => (await w.expect(200, a, 'GET', '/v1/onboarding')).onboarding;
  assert.deepEqual((await get()).steps.filter((s: any) => s.done).map((s: any) => s.id), ['account']);
  await link(w, a); await w.verifyContact(a);
  assert.deepEqual((await get()).steps.filter((s: any) => s.done).map((s: any) => s.id), ['account', 'contact', 'invites']);
  await w.expect(200, a, 'PUT', '/v1/onboarding', { dismissed: true });
  assert.equal((await get()).dismissed, true);
});

test('policy: when a verified contact is required, outreach is refused until it is verified', { skip }, async () => {
  const w = await world({ requireVerifiedContact: true }); const a = await w.member('Asha');
  await w.refused(403, 'CONTACT_NOT_VERIFIED', a, 'POST', '/v1/invites', {});
  await w.verifyContact(a); await link(w, a);
});

test('introductions: a refusal cannot be repeated at once; the target\'s no covers every connector, a connector\'s no only that route', { skip }, async () => {
  const w = await world();
  const asha = await w.member('Asha'), c1 = await w.member('Chandra'), c2 = await w.member('Chitra'), tara = await w.member('Tara');
  for (const c of [c1, c2]) { await w.connect(asha, c); await w.connect(c, tara); }
  const ask = (c: typeof c1) => w.call(asha, 'POST', '/v1/introductions', { connectorId: c.id, targetUsername: tara.username, message: 'May we meet?' });
  const act = (as: typeof c1, id: string, action: string) => w.expect(200, as, 'POST', `/v1/introductions/${id}/transitions`, { action });
  const first = await ask(c1); assert.equal(first.status, 201, first.text);
  await act(c1, first.json.introduction.id, 'connector_decline');
  const again = await ask(c1); assert.equal(again.status, 429, again.text); assert.equal(again.json.error.code, 'COOLDOWN');
  const other = await ask(c2); assert.equal(other.status, 201, 'another connector may still be asked');
  await act(c2, other.json.introduction.id, 'connector_accept'); await act(tara, other.json.introduction.id, 'target_decline');
  assert.equal((await ask(c2)).json.error.code, 'COOLDOWN'); assert.equal((await ask(c1)).json.error.code, 'COOLDOWN');
  // Age the history past the cooldown. Finished requests are immutable by trigger, so triggers are off for this one fixture update.
  await q(`ALTER TABLE introduction_requests DISABLE TRIGGER USER`);
  try { await q(`UPDATE introduction_requests SET created_at = created_at - interval '40 days', updated_at = updated_at - interval '40 days', expires_at = expires_at - interval '40 days', decided_at = decided_at - interval '40 days', connector_accepted_at = connector_accepted_at - interval '40 days' WHERE requester_id = $1`, [asha.id]); }
  finally { await q(`ALTER TABLE introduction_requests ENABLE TRIGGER USER`); }
  assert.equal((await ask(c1)).status, 201, 'possible again after the cooldown');
});

test('off-network: an invited person who joins can export that fact, and deleting their account erases their name and notes at once', { skip }, async () => {
  const w = await world(); const { arjun, priya, rel } = await setup(w);
  const id = (await ask(w, arjun, rel)).json.offnet.id as string;
  await w.expect(200, priya, 'POST', `/v1/offnet/${id}/respond`, { decision: 'accept' });
  const l = (await w.expect(201, priya, 'POST', `/v1/offnet/${id}/invite`, {})).invite;
  const rahul = await w.member('Rahul');
  assert.equal((await redeem(w, rahul, l.token, { knowsInviter: false })).status, 200);
  const exported = await w.call(rahul, 'GET', '/v1/account/export');
  assert.equal(exported.status, 200, exported.text);
  assert.match(exported.text, /offNetworkInvitationsYouAccepted":\[\{"status":"target_joined"/);
  assert.ok(!exported.text.includes('inverter'), 'the requester notes are not part of the invited person\'s export');
  await w.expect(200, rahul, 'POST', '/v1/account/delete', { password: 'correct horse battery', confirm: 'delete my account' });
  const row = (await q(`SELECT status, target_user_id, target_name, target_context, message, closed_at IS NOT NULL AS closed FROM offnet_requests WHERE id = $1`, [id]))[0]!;
  assert.deepEqual(row, { status: 'target_declined', target_user_id: null, target_name: null, target_context: null, message: null, closed: true });
  assert.equal((await views(w, arjun)).requests[0].targetName, null);
});

test('analytics: counts and percentages above the suppression threshold equal what is really in the database', { skip }, async () => {
  const w = await world(); const analyst = await w.staff('Ana', 'analyst'); const hub = await w.member('Hub');
  const people: Member[] = []; for (const n of ['Bea', 'Cai', 'Dev', 'Eli', 'Fay', 'Gus']) people.push(await w.member(n));
  for (const p of people) await w.connect(hub, p);
  for (let i = 0; i < 7; i++) await link(w, hub);
  await q(`UPDATE users SET headline = 'Engineer' WHERE id = ANY($1::uuid[])`, [people.map((p) => p.id)]);
  await q(`UPDATE users SET last_active_on = current_date - 90 WHERE id = $1`, [people[0]!.id]); // outside the 30-day window until they make a request again
  const d = (await w.expect(200, analyst, 'GET', '/v1/analytics')).analytics;
  assert.deepEqual([d.counts.registered, d.counts.completedProfiles, d.counts.mutualConnections, d.counts.invitationsCreated], [8, 6, 6, 7]);
  assert.equal(d.counts.active, await num(`SELECT count(*)::int AS n FROM users WHERE last_active_on > current_date - 30`));
  assert.equal(d.counts.active, 7);
  assert.equal(d.rates.profileCompletionPercent, 75);
  assert.deepEqual([d.counts.introductionRequests, d.counts.verifiedContacts, d.successfulIntroductions], [0, 0, 0]);
});
