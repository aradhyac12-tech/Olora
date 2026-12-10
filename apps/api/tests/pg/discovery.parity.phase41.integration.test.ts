// Phase 4.1: the five parity gaps left open by Phase 4 (affiliations, communities, recommendation explanations, intermediaries, expiry-driven status), asserted across EVERY discovery surface.
// Real routes, real PostgreSQL. Distinctive names are planted so a leak anywhere in a response body is found by substring.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, closeDb, world, type Member, type World } from './trustHarness.ts';
after(closeDb);

let n = 0; const tag = () => `${Date.now().toString(36)}${++n}`;
const inst = async (name: string, status = 'approved') => (await q(`INSERT INTO institutions (name, type, status) VALUES ($1,'university',$2) RETURNING id`, [name, status]))[0]!.id as string;
const aff = (user: Member, institution: string, o: { visible: boolean; expires: string; status?: string; method?: string }) =>
  q(`INSERT INTO affiliations (user_id, institution_id, relation, method, status, is_visible, verified_at, expires_at) VALUES ($1,$2,'student',$3,$4,$5, now() - interval '3 days', now() + $6::interval)`, [user.id, institution, o.method ?? 'admin_confirmation', o.status ?? 'verified', o.visible, o.expires]);
const community = async (name: string, status = 'approved') => (await q(`INSERT INTO communities (name, type, description, status, join_method) VALUES ($1,'local_community','A community used only by a privacy test.',$2,'open') RETURNING id`, [name, status]))[0]!.id as string;
const member = (c: string, u: Member, status: string, show: boolean) => q(`INSERT INTO community_members (community_id, user_id, role, status, show_membership, joined_at) VALUES ($1,$2,'member',$3,$4,now())`, [c, u.id, status, show]);
const restrict = async (t: Member, kind: string) => { const a = (await q(`INSERT INTO moderation_actions (subject_user_id, action, reason) VALUES ($1,$2,'test fixture reason') RETURNING id`, [t.id, kind]))[0]!.id; await q(`INSERT INTO account_restrictions (user_id, action_id, kind, ends_at) VALUES ($1,$2,$3,$4)`, [t.id, a, kind, new Date(Date.now() + 86_400_000)]); };
/** Every response body a viewer can get that could mention another person. */
async function sweep(w: World, v: Member, t: Member, hub?: Member) {
  const calls: Array<[string, () => Promise<{ status: number; text: string }>]> = [
    ['profile', () => w.call(v, 'POST', '/v1/discovery/profile', { username: t.username })], ['nameSearch', () => w.call(v, 'POST', '/v1/discovery/search', { query: t.name })],
    ['suggestions', () => w.call(v, 'POST', '/v1/discover/people', {})], ['directory', () => w.call(v, 'POST', '/v1/discover/directory', {})],
    ['explore', () => w.call(v, 'GET', '/v1/network/explore')], ['route', () => w.call(v, 'GET', `/v1/search?targetId=${t.id}`)], ['journal', () => w.call(v, 'GET', '/v1/journal')]];
  if (hub) calls.push(['exploreVia', () => w.call(v, 'GET', `/v1/network/explore?via=${encodeURIComponent(hub.username)}`)]);
  const out: Record<string, string> = {}; for (const [k, f] of calls) { const r = await f(); assert.ok(r.status < 500, `${k} -> ${r.status} ${r.text.slice(0, 120)}`); out[k] = r.text; } return out;
}
const none = (bodies: Record<string, string>, secrets: string[], why: string) => { for (const [k, t] of Object.entries(bodies)) for (const s of secrets) assert.ok(!t.includes(s), `${why}: "${s}" leaked through ${k}: ${t.slice(0, 160)}`); };

test('A: affiliations. Only a verified, unexpired, visible affiliation of an approved institution is ever shown, and only to a connected viewer; hidden, expired and unapproved ones appear on NO surface', { skip }, async () => {
  const w = await world({ policy: true, findable: true }); const v = await w.member('Viewer Ava'), hub = await w.member('Hub Hugo'), t = await w.member('Target Tara'), stranger = await w.member('Stranger Sol');
  const k = tag(); const names = { hidden: `HiddenUni${k}`, expired: `ExpiredUni${k}`, unapproved: `UnapprovedUni${k}`, visible: `VisibleUni${k}`, pending: `PendingUni${k}` };
  await aff(t, await inst(names.hidden), { visible: false, expires: '300 days' }); await aff(t, await inst(names.expired), { visible: true, expires: '-1 minute' });
  await aff(t, await inst(names.unapproved, 'suspended'), { visible: true, expires: '300 days' }); await aff(t, await inst(names.visible), { visible: true, expires: '300 days' });
  await aff(t, await inst(names.pending), { visible: true, expires: '300 days', status: 'pending' });
  await w.connect(v, hub); await w.connect(hub, t);
  // a stranger (not connected, no path) never gets any affiliation, visible or not
  const s0 = await sweep(w, stranger, t); none(s0, Object.values(names), 'stranger');
  // a viewer who is only two hops away: the profile is locked, so still nothing
  const s1 = await sweep(w, v, t, hub); none(s1, Object.values(names), 'two hops, locked');
  // connected viewer: exactly the visible verified one on the card; the other four nowhere
  await w.connect(v, t); const s2 = await sweep(w, v, t, hub);
  assert.ok(s2.profile!.includes(names.visible), 'the visible verified affiliation is shown to a connected viewer');
  none(s2, [names.hidden, names.expired, names.unapproved, names.pending], 'connected viewer'); // (a connected viewer may also see the visible verified affiliation in name search: it is shown data, not a leak)
  // the owner sees all of their own with their true status, through their own trust summary
  const mine = await w.expect(200, t, 'GET', '/v1/trust'); const text = JSON.stringify(mine);
  for (const nm of [names.hidden, names.visible, names.pending]) assert.ok(text.includes(nm), `owner sees own ${nm}`);
});

test('B: community membership. Only an ACTIVE, SHOWN membership of an APPROVED community is visible; hidden, removed, left, pending and suspended-community memberships leak nowhere, including recommendation reasons', { skip }, async () => {
  const w = await world({ policy: true, findable: true }); const t = await w.member('Target Tina'); const k = tag();
  const cs = { shown: `ShownClub${k}`, hidden: `HiddenClub${k}`, removed: `RemovedClub${k}`, left: `LeftClub${k}`, pending: `PendingClub${k}`, suspended: `SuspendedClub${k}` };
  const ids: Record<string, string> = {}; for (const [kk, nm] of Object.entries(cs)) ids[kk] = await community(nm, kk === 'suspended' ? 'suspended' : 'approved');
  await member(ids.shown!, t, 'active', true); await member(ids.hidden!, t, 'active', false); await member(ids.removed!, t, 'removed', true); await member(ids.left!, t, 'left', true); await member(ids.pending!, t, 'pending', true); await member(ids.suspended!, t, 'active', true);
  // viewer 1 shares NO community: connected, sees only the shown one on the card
  const v1 = await w.member('Viewer One'); await w.connect(v1, t); const s1 = await sweep(w, v1, t);
  assert.ok(s1.profile!.includes(cs.shown), 'a shown, active, approved membership is on the card'); none(s1, [cs.hidden, cs.removed, cs.left, cs.pending, cs.suspended], 'viewer 1');
  // viewer 2 belongs to EVERY one of those communities, so a shared-community recommendation reason is possible: it may name only the shown one
  const v2 = await w.member('Viewer Two'); for (const kk of Object.keys(cs)) await member(ids[kk]!, v2, 'active', false);
  const sug = await w.expect(200, v2, 'POST', '/v1/discover/people', {}); const mineSug = JSON.stringify((sug.result?.suggestions ?? sug.suggestions ?? sug.result ?? sug) as unknown);
  for (const nm of [cs.hidden, cs.removed, cs.left, cs.pending, cs.suspended]) assert.ok(!mineSug.includes(nm), `a recommendation reason revealed ${nm}`);
  const s2 = await sweep(w, v2, t); for (const nm of [cs.hidden, cs.removed, cs.left, cs.pending, cs.suspended]) assert.ok(!s2.profile!.includes(nm) && !s2.suggestions!.includes(nm) && !s2.nameSearch!.includes(nm) && !s2.directory!.includes(nm), `${nm} leaked about the target`);
  // blocked and suspended people: their shown membership gives nothing away
  const v3 = await w.member('Viewer Three'); const b = await w.member('Blocked Bo'), sus = await w.member('Suspended Su'); const secret = `BlockedOnlyClub${k}`, secret2 = `SuspendedOnlyClub${k}`;
  const c1 = await community(secret), c2 = await community(secret2); await member(c1, b, 'active', true); await member(c2, sus, 'active', true); await member(c1, v3, 'active', true); await member(c2, v3, 'active', true);
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [v3.id, b.id]); await restrict(sus, 'suspend_temporary');
  for (const [person, nm] of [[b, secret], [sus, secret2]] as const) { const s = await sweep(w, v3, person); for (const key of ['profile', 'nameSearch', 'suggestions', 'directory', 'explore', 'route']) assert.ok(!s[key]!.includes(person.username) && !s[key]!.includes(person.name), `${key} showed an excluded person`); void nm; }
  const sug3 = JSON.stringify(await w.expect(200, v3, 'POST', '/v1/discover/people', {})); assert.ok(!sug3.includes(b.username) && !sug3.includes(sus.username), 'no recommendation for a blocked or suspended member, whatever the shared community');
});

test('C: recommendation explanations never reveal hidden affiliations, hidden memberships, private contacts, hidden paths or a blocked intermediary', { skip }, async () => {
  const w = await world({ policy: true, findable: true }); const v = await w.member('Viewer Cleo'), hub = await w.member('Hub Hasan'), t = await w.member('Target Timur'); const k = tag();
  await w.connect(v, hub); await w.connect(hub, t); await aff(t, await inst(`SecretUni${k}`), { visible: false, expires: '300 days' });
  const cl = await community(`SecretClub${k}`); await member(cl, t, 'active', false); await member(cl, v, 'active', false);
  await q(`UPDATE users SET show_mutual_connections = false WHERE id = $1`, [t.id]);
  const reasons = async () => JSON.stringify(await w.expect(200, v, 'POST', '/v1/discover/people', {}));
  let r = await reasons(); assert.ok(!r.includes(`SecretUni${k}`) && !r.includes(`SecretClub${k}`), 'hidden affiliation and hidden membership never explain a suggestion');
  assert.ok(!r.includes(hub.name) && !r.includes(hub.username) && !r.includes(hub.id), 'the path reason never names the middle person');
  const sw = await sweep(w, v, t, hub); assert.ok(!sw.profile!.includes(hub.name) && !sw.nameSearch!.includes(hub.name), 'a target who hides mutual connections does not name them on the card or in search');
  // the intermediary is blocked by the viewer: the target must no longer be explained through them, and the blocked person is not named anywhere
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [v.id, hub.id]); r = await reasons();
  assert.ok(!r.includes(hub.name) && !r.includes(hub.username) && !r.includes(hub.id), 'blocked intermediary identity never appears');
  assert.ok(!/Connected to you through two confirmed relationships/.test(r) || !r.includes(t.username), 'no "connected through" explanation for the target once the only path runs through a blocked person');
  const sw2 = await sweep(w, v, t, hub); for (const [key, text] of Object.entries(sw2)) assert.ok(!text.includes(hub.username) || key === 'exploreVia', `${key} named the blocked intermediary`);
  // private contacts: nothing about the target's contact details is in any explanation
  const t2 = await w.member('Target Contact'); await w.connect(v, t2); assert.ok(!(await reasons()).includes(t2.email), 'no raw email in any explanation');
});

test('D: intermediary eligibility. An eligible one is a route; blocked, suspended, introductions-off and removed ones are not, and one who becomes ineligible mid-request leaves no route after the change', { skip }, async () => {
  const w = await world({ policy: true, findable: true });
  const route = async (v: Member, t: Member) => (await w.expect(200, v, 'POST', '/v1/discovery/profile', { username: t.username })).profile.route as string;
  const mk = async (label: string) => { const v = await w.member(`V ${label}`), hub = await w.member(`Hub ${label}`), t = await w.member(`T ${label}`); const vh = await w.connect(v, hub); await w.connect(hub, t); return { v, hub, t, vh }; };
  const ok = await mk('ok'); assert.equal(await route(ok.v, ok.t), 'available', 'sanity: an eligible intermediary gives a route');
  const blockedByViewer = await mk('blockedv'); await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [blockedByViewer.v.id, blockedByViewer.hub.id]); assert.equal(await route(blockedByViewer.v, blockedByViewer.t), 'none');
  const blockedByTarget = await mk('blockedt'); await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [blockedByTarget.t.id, blockedByTarget.hub.id]); assert.equal(await route(blockedByTarget.v, blockedByTarget.t), 'none');
  const susp = await mk('susp'); await restrict(susp.hub, 'suspend_temporary'); assert.equal(await route(susp.v, susp.t), 'none');
  const barred = await mk('barred'); await restrict(barred.hub, 'suspend_introductions'); assert.equal(await route(barred.v, barred.t), 'none');
  const off = await mk('off'); await q(`UPDATE users SET accepts_introductions = false WHERE id = $1`, [off.hub.id]); assert.equal(await route(off.v, off.t), 'none');
  const removed = await mk('removed'); await q(`UPDATE relationships SET revoked_at = now() WHERE id = $1`, [removed.vh]); assert.equal(await route(removed.v, removed.t), 'none');
  // the route response itself never names an ineligible person (lookup by id)
  for (const x of [blockedByViewer, blockedByTarget, susp, barred, off, removed]) { const r = await w.call(x.v, 'GET', `/v1/search?targetId=${x.t.id}`); assert.ok(!r.text.includes(x.hub.name) && !r.text.includes(x.hub.username), `an ineligible intermediary was named: ${r.text.slice(0, 160)}`); }
  // becomes ineligible during path generation: a burst of requests races the change; after it is acknowledged NO later request shows a route
  const race = await mk('race'); const burst = () => Promise.all([w.call(race.v, 'POST', '/v1/discovery/profile', { username: race.t.username }), w.call(race.v, 'GET', `/v1/search?targetId=${race.t.id}`), w.call(race.v, 'POST', '/v1/discover/people', {})]);
  const racing = burst(); const change = w.call(race.v, 'POST', '/v1/blocks', { subject: { connectionId: race.vh } }); const [during] = await Promise.all([racing, change]); for (const r of during) assert.ok(r.status < 500, `racing request failed: ${r.status}`);
  const after = await sweep(w, race.v, race.t); for (const [key, text] of Object.entries(after)) assert.ok(!text.includes(race.hub.username), `${key} still names the intermediary after the block was acknowledged`);
  assert.equal(await route(race.v, race.t), 'none');
});

test('E: an expired affiliation loses its verified badge on every discovery and profile surface, and reviewer-reviewed evidence is never labelled institution-confirmed', { skip }, async () => {
  const w = await world({ policy: true, findable: true }); const v = await w.member('Viewer Eli'), t = await w.member('Target Esra'); await w.connect(v, t); const k = tag(); const nm = `ExpiringUni${k}`;
  const i = await inst(nm); await aff(t, i, { visible: true, expires: '10 days' });
  const kinds = async () => ((await w.expect(200, v, 'POST', '/v1/discovery/profile', { username: t.username })).profile.evidence as Array<{ kind: string; label: string; detail?: string }>);
  assert.ok((await kinds()).some((e) => e.kind === 'affiliation' && e.detail === nm), 'sanity: shown while valid');
  await q(`UPDATE affiliations SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [t.id]);
  assert.ok(!(await kinds()).some((e) => e.kind === 'affiliation'), 'no affiliation badge on the card once expired');
  const s = await sweep(w, v, t); none(s, [nm], 'expired');
  const dir = JSON.stringify(await w.expect(200, v, 'POST', '/v1/discover/directory', {})); assert.ok(!dir.includes(nm), 'not in the directory');
  // terminology: a document-reviewed (manual) affiliation is labelled for what it is
  const t2 = await w.member('Target Manual'); await w.connect(v, t2); const nm2 = `ManualUni${k}`; await aff(t2, await inst(nm2), { visible: true, expires: '100 days', method: 'manual_review' });
  const ev = ((await w.expect(200, v, 'POST', '/v1/discovery/profile', { username: t2.username })).profile.evidence as Array<{ kind: string; label: string }>).find((e) => e.kind === 'affiliation');
  assert.ok(ev, 'shown'); assert.ok(!/institution.confirmed/i.test(ev!.label), `reviewer-reviewed evidence must not be labelled institution-confirmed: ${ev!.label}`);
  await q(`UPDATE affiliations SET status = 'expired' WHERE user_id = $1`, [t2.id]); assert.ok(!((await w.expect(200, v, 'POST', '/v1/discovery/profile', { username: t2.username })).profile.evidence as Array<{ kind: string }>).some((e) => e.kind === 'affiliation'), 'status=expired also removes it');
});
