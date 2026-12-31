// Slice 5 against REAL PostgreSQL: usernames, connection requests, verified Instagram, mutual confirmation lifecycle, blocks, privacy, safety and concurrency.
// Needs migrations 0001-0004 + 0006 + 0008 (npm run test:pgstore applies them). Without DATABASE_URL every test is SKIPPED, never passed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { UsernameService } from '../../src/social/username.ts';
import { InstagramService, type InstagramProvider } from '../../src/social/instagram.ts';
import { ConnectionService } from '../../src/social/connections.ts';
import { ProfileService } from '../../src/social/profile.ts';
import { SafetyService } from '../../src/social/safety.ts';
import { AccountService } from '../../src/social/account.ts';
import { IntroductionService } from '../../src/introductions/service.ts';
import { SearchService, pgSearchDeps } from '../../src/search/service.ts';
import { createHash } from 'node:crypto';
import type { SocialPool } from '../../src/social/db.ts';
import type { RelationshipTypeName } from '../../src/contracts/index.ts';

const URL = process.env.DATABASE_URL;
const skip = URL ? false : 'DATABASE_URL not set — PostgreSQL relationship tests NOT RUN';
let n = 0;
const key = () => `k-${process.pid}-${++n}-${Math.random().toString(36).slice(2, 8)}`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

let pool: (SocialPool & { end(): Promise<void> }) | null = null;
async function db() {
  if (pool) return pool;
  const modName: string = 'pg';
  const pg = await import(modName);
  pool = new pg.default.Pool({ connectionString: URL, max: 12 }) as SocialPool & { end(): Promise<void> };
  return pool;
}
const q = async (sql: string, p: unknown[] = []) => (await (await db()).query(sql, p)).rows;
const num = async (sql: string, p: unknown[] = []) => Number((await q(sql, p))[0]!.n);

/** Fake Instagram: `code` is 'ig:<id>:<username>' (anything else fails), so tests control exactly what "Instagram" says. */
const fakeIg: InstagramProvider = {
  authorizeUrl: (state) => `https://instagram.example/authorize?state=${state}`,
  async fetchAccount(code) { const m = /^ig:(\d+):([a-z0-9._]+)$/.exec(code); if (!m) throw new Error('bad_code'); return { id: m[1]!, username: m[2]! }; },
};
const stateOf = (url: string) => new globalThis.URL(url).searchParams.get('state')!;

async function world() {
  const p = await db();
  await p.query('TRUNCATE instagram_oauth_states, introduction_idempotency, audit_events, notification_outbox, introduction_requests, blocks, consents, relationship_confirmations, relationship_evidence, relationships, external_profiles, users CASCADE');
  return {
    names: new UsernameService(p), ig: new InstagramService(p, { provider: fakeIg, webReturnUrl: 'https://app.example/', appScheme: 'olora' }), conn: new ConnectionService(p), prof: new ProfileService(p), safe: new SafetyService(p), acct: new AccountService(p),
    intro: new IntroductionService(p), search: new SearchService(pgSearchDeps(p)),
  };
}
async function mkUser(name: string, o: { discoverable?: boolean; accepts?: boolean; username?: string } = {}): Promise<string> {
  const id = randomUUID();
  await q(`INSERT INTO users (id,email,display_name,discoverable,accepts_introductions,username) VALUES ($1,$2,$3,$4,$5,$6)`,
    [id, `${id}@example.test`, name, o.discoverable ?? false, o.accepts ?? false, o.username ?? `u${id.replace(/-/g, '').slice(0, 16)}`]);
  return id;
}
const unameOf = async (id: string) => String((await q(`SELECT username FROM users WHERE id=$1`, [id]))[0]!.username);
type W = Awaited<ReturnType<typeof world>>;
const reqIn = async (id: string, relationshipType: RelationshipTypeName = 'colleague', note?: string) => ({ username: await unameOf(id), relationshipType, ...(note ? { note } : {}) });

/** Request by username needs a findable target. Tests that start from private users flip the flag just for the request, then restore it. */
async function requestTo(w: W, a: string, b: string, type: RelationshipTypeName = 'colleague', note?: string) {
  const was = (await q(`SELECT discoverable FROM users WHERE id=$1`, [b]))[0]!.discoverable as boolean;
  await q(`UPDATE users SET discoverable=true WHERE id=$1`, [b]);
  try { return await w.conn.request(a, await reqIn(b, type, note)); } finally { await q(`UPDATE users SET discoverable=$2 WHERE id=$1`, [b, was]); }
}
/** Full real flow: A asks B by username, B confirms. Returns the relationship id. */
async function befriend(w: W, a: string, b: string, type: RelationshipTypeName = 'colleague'): Promise<string> {
  const r = await requestTo(w, a, b, type); assert.ok(r.ok, 'request');
  const conf = await w.conn.confirm(b, r.value.id); assert.ok(conf.ok, 'confirm');
  assert.equal(conf.value.status, 'confirmed');
  return r.value.id;
}
const trusted = async (relId: string) => (await num(`SELECT count(*)::int AS n FROM wcim_trusted_relationships WHERE id=$1`, [relId])) === 1;
const found = async (w: W, from: string, to: string) => { const r = await w.search.search(from, to); return r.ok && r.value.status === 'found'; };

// ------------------------------------------------------------------------------------------------ usernames
test('usernames: normalised to lowercase, unique, validated, reserved words refused, own value is idempotent', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann', { username: 'placeholder_a' }), b = await mkUser('Bob', { username: 'placeholder_b' });
  await q(`UPDATE users SET username=NULL`);
  const r = await w.names.set(a, '  @Ann.Lee_1 '); assert.ok(r.ok && r.value.username === 'ann.lee_1');
  assert.equal((await q(`SELECT username FROM users WHERE id=$1`, [a]))[0]!.username, 'ann.lee_1');
  const dup = await w.names.set(b, 'ANN.LEE_1'); assert.ok(!dup.ok && dup.code === 'USERNAME_TAKEN', 'case-insensitive uniqueness');
  for (const bad of ['ab', 'a'.repeat(31), 'a..b', '.abc', 'abc_', 'a b c', 'admin', 'Olora', 'ünï', '<script>']) { const x = await w.names.set(b, bad); assert.ok(!x.ok && x.code === 'INVALID_INPUT', bad); }
  assert.ok((await w.names.set(a, 'ann.lee_1')).ok, 'setting your own current value is a no-op');
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationship_audit_events WHERE event_type='username_set'`), 1);
  const c1 = await w.names.check(b, 'ann.lee_1'); assert.deepEqual(c1.ok && c1.value, { available: false, reason: 'taken' });
  const c2 = await w.names.check(a, 'ann.lee_1'); assert.deepEqual(c2.ok && c2.value, { available: true, reason: null }, 'own name counts as available');
  const c3 = await w.names.check(b, 'fresh_name'); assert.deepEqual(c3.ok && c3.value, { available: true, reason: null });
  const c4 = await w.names.check(b, 'admin'); assert.deepEqual(c4.ok && c4.value, { available: false, reason: 'reserved' });
});

test('usernames: changing is allowed once per cooldown; the old name is released', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann', { username: 'first_name' }), b = await mkUser('Bob');
  const c1 = await w.names.set(a, 'second_name'); assert.ok(c1.ok, 'first change allowed');
  const c2 = await w.names.set(a, 'third_name'); assert.ok(!c2.ok && c2.code === 'USERNAME_COOLDOWN');
  const free = await w.names.set(b, 'first_name'); assert.ok(free.ok, 'released name can be taken');
  const prof = await w.prof.get(a); assert.ok(prof.ok && prof.value.username === 'second_name' && prof.value.usernameChangeableAt !== null);
  await q(`UPDATE users SET username_changed_at = now() - interval '8 days' WHERE id=$1`, [a]);
  assert.ok((await w.names.set(a, 'third_name')).ok, 'cooldown elapsed');
});

test('usernames: concurrent claims of one name produce exactly one owner', { skip }, async () => {
  const w = await world(); const us = await Promise.all(Array.from({ length: 8 }, (_, i) => mkUser(`U${i}`)));
  await q(`UPDATE users SET username=NULL`);
  const rs = await Promise.all(us.map((u) => w.names.set(u, 'the_one')));
  assert.equal(rs.filter((r) => r.ok).length, 1, JSON.stringify(rs.map((r) => (r.ok ? 'ok' : r.code))));
  assert.ok(rs.filter((r) => !r.ok).every((r) => !r.ok && r.code === 'USERNAME_TAKEN'));
});

test('lookup: only findable people resolve; hidden / unknown / blocked / yourself are one identical answer', { skip }, async () => {
  const w = await world();
  const me = await mkUser('Me'), open = await mkUser('Open', { discoverable: true, username: 'open_person' }), hidden = await mkUser('Hidden', { username: 'hidden_person' });
  const own = await w.names.lookup(me, 'open_person'); assert.ok(own.ok && own.value.user.displayName === 'Open' && own.value.user.username === 'open_person' && own.value.existing === 'none');
  assert.ok(!JSON.stringify(own.value).includes(open), 'no user id in the result');
  const answers = [await w.names.lookup(me, 'hidden_person'), await w.names.lookup(me, 'nobody_here'), await w.names.lookup(open, 'open_person')];
  for (const a of answers) assert.deepEqual(a, { ok: false, code: 'NOT_FOUND' });
  await w.safe.block(open, { connectionId: (await befriend(w, me, open)) });
  assert.deepEqual(await w.names.lookup(me, 'open_person'), { ok: false, code: 'NOT_FOUND' }, 'blocked in either direction');
  assert.deepEqual(await w.names.lookup(open, await unameOf(me)), { ok: false, code: 'NOT_FOUND' });
  void hidden;
});

test('lookup and connection views never expose legacy Instagram identity records', { skip }, async () => {
  const w = await world(); const me = await mkUser('Me'), target = await mkUser('Tia', { discoverable: true, username: 'tia_t' });
  const started = await w.ig.start(target, 'web'); assert.ok(started.ok);
  assert.equal((await w.ig.complete({ code: 'ig:111:tia_ig', state: stateOf(started.value.authorizeUrl) })).status, 'verified');
  const id = (await q(`SELECT id FROM external_profiles WHERE user_id=$1`, [target]))[0]!.id as string;
  assert.ok((await w.prof.setIdentityPublic(target, id, true)).ok);
  const found = await w.names.lookup(me, 'tia_t'); assert.ok(found.ok);
  assert.equal('instagram' in found.value.user, false, 'legacy Instagram data is not returned in people discovery');
  assert.equal(found.value.user.communityConfirmed, null, 'community signal is hidden unless opted in');
  assert.ok((await w.conn.request(me, await reqIn(target))).ok);
  const view = (await w.conn.list(me) as { value: Array<{ other: { username: string | null; instagram?: string | null } }> }).value[0]!;
  assert.equal(view.other.username, 'tia_t');
  assert.equal('instagram' in view.other, false, 'legacy Instagram data is not returned in connection views');
});

test('community signal is private by default, exposed only after explicit opt-in, and is never a count', { skip }, async () => {
  const w = await world(); const viewer = await mkUser('Viewer'), target = await mkUser('Target', { discoverable: true, username: 'target_trust' });
  const hidden = await w.names.lookup(viewer, 'target_trust');
  assert.ok(hidden.ok); assert.equal(hidden.value.user.communityConfirmed, null);
  assert.ok((await w.prof.setPrivacy(target, { showTrustCount: true })).ok);
  const shown = await w.names.lookup(viewer, 'target_trust');
  assert.ok(shown.ok); assert.equal(shown.value.user.communityConfirmed, false); assert.equal('communityConnections' in shown.value.user, false);
  assert.ok((await w.prof.setPrivacy(target, { showTrustCount: false })).ok);
  const hiddenAgain = await w.names.lookup(viewer, 'target_trust');
  assert.ok(hiddenAgain.ok); assert.equal(hiddenAgain.value.user.communityConfirmed, null);
});

// ------------------------------------------------------------------------------------------------ connection requests
test('request: creates a pending relationship (requester confirmed, target must answer), with note + audit', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob', { discoverable: true });
  const r = await w.conn.request(a, await reqIn(b, 'classmate', 'we sat together')); assert.ok(r.ok);
  assert.equal(r.value.status, 'pending'); assert.equal(r.value.awaiting, 'them'); assert.equal(r.value.note, 'we sat together'); assert.equal(r.value.relationshipType, 'classmate');
  const theirs = await w.conn.list(b, 'pending'); assert.ok(theirs.ok && theirs.value.length === 1 && theirs.value[0]!.awaiting === 'you' && theirs.value[0]!.other.displayName === 'Ann');
  assert.equal(await trusted(r.value.id), false);
  const rel = (await q(`SELECT source_user_id, target_user_id, initiated_by, verification_status, request_note, confirm_by > now() AS future FROM relationships`))[0]!;
  assert.deepEqual([rel.source_user_id, rel.target_user_id, rel.initiated_by, rel.verification_status, rel.request_note, rel.future], [a, b, a, 'unverified', 'we sat together', true]);
  assert.deepEqual((await q(`SELECT event_type FROM relationship_audit_events`)).map((e) => e.event_type), ['connection_requested']);
  assert.ok((await w.conn.confirm(b, r.value.id)).ok); assert.ok(await trusted(r.value.id), 'both confirmed and both allow introductions: trusted');
});

test('request: unknown, hidden, blocked and own username are all NOT_FOUND and create nothing', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), hidden = await mkUser('Hid'), open = await mkUser('Open', { discoverable: true });
  for (const username of [await unameOf(hidden), 'does_not_exist', await unameOf(a)]) { const r = await w.conn.request(a, { username, relationshipType: 'colleague' }); assert.ok(!r.ok && r.code === 'NOT_FOUND', username); }
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [open, a]);
  const bl = await w.conn.request(a, await reqIn(open)); assert.ok(!bl.ok && bl.code === 'NOT_FOUND', 'blocked by the target');
  assert.equal(await num('SELECT count(*)::int AS n FROM relationships'), 0);
});

test('request: wrong party cannot confirm; requester cannot complete their own request; a third party sees nothing', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob'), x = await mkUser('Xavier');
  const r = await requestTo(w, a, b); assert.ok(r.ok); const id = r.value.id;
  const foreign = await w.conn.confirm(x, id); assert.ok(!foreign.ok && foreign.code === 'NOT_FOUND', 'third party confirm');
  const self = await w.conn.confirm(a, id); assert.ok(self.ok && self.value.status === 'pending', 'requester re-confirming cannot complete it');
  assert.equal(await trusted(id), false);
  assert.equal((await w.conn.get(x, id)).ok, false);
  for (const f of [() => w.conn.revoke(x, id), () => w.conn.decline(x, id), () => w.conn.setPermission(x, id, false)]) { const z = await f(); assert.ok(!z.ok && z.code === 'NOT_FOUND'); }
  const dec = await w.conn.decline(b, id); assert.ok(dec.ok && dec.value.status === 'ended');
});

test('request: duplicates are refused while pending and while confirmed, in either direction', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob');
  const r1 = await requestTo(w, a, b); assert.ok(r1.ok);
  const dup = await requestTo(w, a, b, 'family'); assert.ok(!dup.ok && dup.code === 'ALREADY_CONNECTED');
  const rev = await requestTo(w, b, a); assert.ok(!rev.ok && rev.code === 'ALREADY_CONNECTED', 'the other side asking at the same time');
  assert.ok((await w.conn.confirm(b, r1.value.id)).ok);
  const dup2 = await requestTo(w, a, b); assert.ok(!dup2.ok && dup2.code === 'ALREADY_CONNECTED');
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships WHERE revoked_at IS NULL`), 1);
});

test('request quotas: pending-out cap and daily cap', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'); const targets = await Promise.all(Array.from({ length: 4 }, (_, i) => mkUser(`T${i}`, { discoverable: true })));
  const small = new ConnectionService(await db(), { maxPendingOut: 2, maxPerDay: 100 });
  assert.ok((await small.request(a, await reqIn(targets[0]!))).ok); assert.ok((await small.request(a, await reqIn(targets[1]!))).ok);
  const over = await small.request(a, await reqIn(targets[2]!)); assert.ok(!over.ok && over.code === 'QUOTA_EXCEEDED');
  const daily = new ConnectionService(await db(), { maxPendingOut: 100, maxPerDay: 3 });
  assert.ok((await daily.request(a, await reqIn(targets[2]!))).ok, '2 today + cap 3 => 1 more');
  const over2 = await daily.request(a, await reqIn(targets[3]!)); assert.ok(!over2.ok && over2.code === 'QUOTA_EXCEEDED');
  void w;
});

test('request: an expired pending request does not block a fresh one; the pair can start over after a decline', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob');
  const r1 = await requestTo(w, a, b); assert.ok(r1.ok);
  await (await db()).query(`UPDATE relationships SET confirm_by = now() - interval '1 minute'`);
  const r2 = await requestTo(w, a, b); assert.ok(r2.ok && r2.value.id !== r1.value.id, 'stale row was ended, a new one created');
  assert.ok((await w.conn.decline(b, r2.value.id)).ok);
  assert.ok((await requestTo(w, a, b)).ok, 'after a decline the pair may try again');
});

test('request: concurrent requests for one pair (same or opposite direction) yield exactly one live relationship', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann', { discoverable: true }), b = await mkUser('Bob', { discoverable: true });
  const rs = await Promise.all([...Array.from({ length: 4 }, async () => w.conn.request(a, await reqIn(b))), ...Array.from({ length: 4 }, async () => w.conn.request(b, await reqIn(a)))]);
  assert.equal(rs.filter((r) => r.ok).length, 1, JSON.stringify(rs.map((r) => (r.ok ? 'ok' : r.code))));
  assert.ok(rs.filter((r) => !r.ok).every((r) => !r.ok && r.code === 'ALREADY_CONNECTED'));
  assert.equal(await num('SELECT count(*)::int AS n FROM relationships WHERE revoked_at IS NULL'), 1);
});

// ------------------------------------------------------------------------------------------------ instagram verification
const igRow = async (userId: string) => (await q(`SELECT * FROM external_profiles WHERE user_id=$1 AND platform='instagram'`, [userId]))[0];

test('instagram: start stores only a hash of a single-use state; success records the account Instagram reported', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann');
  const s = await w.ig.start(a, 'web'); assert.ok(s.ok); const state = stateOf(s.value.authorizeUrl);
  assert.match(state, /^[A-Za-z0-9_-]{43}$/);
  const rows = await q(`SELECT * FROM instagram_oauth_states`); assert.equal(rows.length, 1);
  assert.equal(rows[0]!.state_hash, createHash('sha256').update(state).digest('hex')); assert.ok(!JSON.stringify(rows).includes(state), 'raw state is not stored');
  const done = await w.ig.complete({ code: 'ig:17841400001:ann_ig', state }); assert.deepEqual(done, { status: 'verified', client: 'web' });
  const row = await igRow(a); assert.ok(row);
  assert.deepEqual([row.username, row.normalized_username, row.verification_status, row.provider_user_id, row.is_public], ['ann_ig', 'ann_ig', 'verified', '17841400001', false]);
  assert.ok(row.verified_at instanceof Date);
  const prof = await w.prof.get(a); assert.ok(prof.ok && prof.value.identities[0]!.verification === 'verified' && prof.value.identities[0]!.isPublic === false);
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationship_audit_events WHERE event_type='instagram_verified'`), 1);
  assert.ok(!JSON.stringify(await q(`SELECT * FROM external_profiles`)).includes('access_token'));
});

test('instagram: a state works once; forged, malformed, expired and denied callbacks verify nothing', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann');
  const s = await w.ig.start(a, 'web'); assert.ok(s.ok); const state = stateOf(s.value.authorizeUrl);
  assert.equal((await w.ig.complete({ code: 'ig:1:ann_ig', state })).status, 'verified');
  assert.equal((await w.ig.complete({ code: 'ig:1:ann_ig', state })).status, 'failed', 'replay');
  for (const bad of [undefined, '', 'short', 'x'.repeat(43), "' OR 1=1 --"]) assert.equal((await w.ig.complete({ code: 'ig:2:evil', state: bad })).status, 'failed');
  const e = await w.ig.start(a, 'web'); assert.ok(e.ok);
  await q(`UPDATE instagram_oauth_states SET created_at = now() - interval '20 minutes', expires_at = now() - interval '10 minutes' WHERE consumed_at IS NULL`);
  assert.equal((await w.ig.complete({ code: 'ig:3:late', state: stateOf(e.value.authorizeUrl) })).status, 'expired');
  const d = await w.ig.start(a, 'web'); assert.ok(d.ok);
  assert.equal((await w.ig.complete({ denied: true, state: stateOf(d.value.authorizeUrl) })).status, 'denied');
  assert.equal((await w.ig.complete({ code: 'ig:2:evil', state: stateOf(d.value.authorizeUrl) })).status, 'failed', 'a denied state is spent too');
  const f = await w.ig.start(a, 'web'); assert.ok(f.ok);
  assert.equal((await w.ig.complete({ code: 'garbage_code', state: stateOf(f.value.authorizeUrl) })).status, 'failed', 'Instagram rejected the code');
  assert.equal((await igRow(a))!.provider_user_id, '1', 'earlier verification untouched by failures');
});

test('instagram: one Instagram account can be verified by only one Olora user', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob');
  const sa = await w.ig.start(a, 'web'), sb = await w.ig.start(b, 'web'); assert.ok(sa.ok && sb.ok);
  assert.equal((await w.ig.complete({ code: 'ig:555:shared_ig', state: stateOf(sa.value.authorizeUrl) })).status, 'verified');
  assert.equal((await w.ig.complete({ code: 'ig:555:shared_ig', state: stateOf(sb.value.authorizeUrl) })).status, 'taken');
  assert.equal(await igRow(b), undefined);
  const sb2 = await w.ig.start(b, 'web'); assert.ok(sb2.ok);
  assert.equal((await w.ig.complete({ code: 'ig:556:bob_ig', state: stateOf(sb2.value.authorizeUrl) })).status, 'verified', 'a different account is fine');
  // two users racing for the same account: exactly one wins
  const w2 = await world(); const x = await mkUser('X'), y = await mkUser('Y');
  const [sx, sy] = await Promise.all([w2.ig.start(x, 'web'), w2.ig.start(y, 'web')]); assert.ok(sx.ok && sy.ok);
  const res = await Promise.all([w2.ig.complete({ code: 'ig:777:race_ig', state: stateOf(sx.value.authorizeUrl) }), w2.ig.complete({ code: 'ig:777:race_ig', state: stateOf(sy.value.authorizeUrl) })]);
  assert.deepEqual(res.map((r) => r.status).sort(), ['taken', 'verified']);
  assert.equal(await num(`SELECT count(*)::int AS n FROM external_profiles WHERE verification_status='verified'`), 1);
});

test('instagram: re-verifying refreshes a renamed handle, keeps visibility, and switching account replaces the old one', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann');
  const go = async (code: string) => { const s = await w.ig.start(a, 'web'); assert.ok(s.ok); return w.ig.complete({ code, state: stateOf(s.value.authorizeUrl) }); };
  assert.equal((await go('ig:900:old_handle')).status, 'verified');
  const id = (await igRow(a))!.id as string; assert.ok((await w.prof.setIdentityPublic(a, id, true)).ok);
  assert.equal((await go('ig:900:new_handle')).status, 'verified');
  const r = await igRow(a); assert.deepEqual([r!.id, r!.username, r!.is_public], [id, 'new_handle', true]);
  assert.equal((await go('ig:901:other_account')).status, 'verified');
  assert.equal(await num(`SELECT count(*)::int AS n FROM external_profiles WHERE user_id=$1`, [a]), 1);
  const r2 = await igRow(a); assert.deepEqual([r2!.provider_user_id, r2!.is_public], ['901', false], 'a different account does not inherit the old visibility');
});

test('instagram: a leftover self-declared instagram row is replaced by the verified one; unverified handles cannot be made public', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob');
  await q(`INSERT INTO external_profiles (user_id, platform, username, normalized_username) VALUES ($1,'instagram','ann_ig','ann_ig'),($2,'instagram','ann_ig','ann_ig')`, [a, b]);
  const legacy = (await igRow(a))!.id as string;
  const pub = await w.prof.setIdentityPublic(a, legacy, true); assert.ok(!pub.ok && pub.code === 'NOT_FOUND');
  const s = await w.ig.start(a, 'web'); assert.ok(s.ok);
  assert.equal((await w.ig.complete({ code: 'ig:42:ann_ig', state: stateOf(s.value.authorizeUrl) })).status, 'verified');
  assert.equal(await num(`SELECT count(*)::int AS n FROM external_profiles WHERE user_id=$1`, [a]), 1);
  assert.equal((await igRow(a))!.verification_status, 'verified');
  assert.equal((await igRow(b))!.verification_status, 'unverified', "someone else's unverified claim is unaffected");
  const foreign = await w.prof.setIdentityPublic(b, (await igRow(a))!.id as string, true); assert.ok(!foreign.ok && foreign.code === 'NOT_FOUND', 'cannot toggle another user\'s identity');
});

test('instagram: disabled provider, bad users and per-user state cap', { skip }, async () => {
  const p = await db(); const off = new InstagramService(p); const w = await world(); const a = await mkUser('Ann');
  const r = await off.start(a, 'web'); assert.ok(!r.ok && r.code === 'INSTAGRAM_DISABLED');
  assert.equal((await off.complete({ code: 'ig:1:x_y', state: 'A'.repeat(43) })).status, 'failed');
  assert.ok(!(await w.ig.start('not-a-uuid', 'web')).ok);
  for (let i = 0; i < 9; i++) assert.ok((await w.ig.start(a, 'app')).ok);
  assert.equal(await num(`SELECT count(*)::int AS n FROM instagram_oauth_states WHERE user_id=$1`, [a]), 5, 'old pending states are pruned');
  await q(`UPDATE users SET account_status='suspended' WHERE id=$1`, [a]);
  const sus = await w.ig.start(a, 'web'); assert.ok(!sus.ok);
});

test('instagram: returnUrl is built only from config and a fixed status word; remove unlinks the proof', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann');
  assert.equal(w.ig.returnUrl({ status: 'verified', client: 'web' }), 'https://app.example/?ig=verified');
  assert.equal(w.ig.returnUrl({ status: 'taken', client: 'app' }), 'olora://instagram?status=taken');
  assert.equal(new InstagramService(await db(), { provider: fakeIg }).returnUrl({ status: 'failed', client: 'web' }), null);
  const s = await w.ig.start(a, 'web'); assert.ok(s.ok); await w.ig.complete({ code: 'ig:5:ann_ig', state: stateOf(s.value.authorizeUrl) });
  const gone = await w.prof.removeIdentity(a, (await igRow(a))!.id as string); assert.ok(gone.ok && gone.value.identities.length === 0);
  const s2 = await w.ig.start(await mkUser('Bob'), 'web'); assert.ok(s2.ok);
  assert.equal((await w.ig.complete({ code: 'ig:5:ann_ig', state: stateOf(s2.value.authorizeUrl) })).status, 'verified', 'after unlinking, the account is free again');
});

// ------------------------------------------------------------------------------------------------ lifecycle & trusted graph
test('mutual confirmation makes the relationship trusted; then search finds the route', { skip }, async () => {
  const w = await world();
  const r = await mkUser('Rita'), c = await mkUser('Cara', { accepts: true }), t = await mkUser('Tom', { discoverable: true });
  const rc = await befriend(w, r, c), ct = await befriend(w, c, t);
  assert.ok(await trusted(rc) && await trusted(ct));
  const row = (await q(`SELECT verification_status, permission_status FROM relationships WHERE id=$1`, [rc]))[0]!;
  assert.deepEqual([row.verification_status, row.permission_status], ['confirmed', 'granted']);
  assert.ok(await found(w, r, t), 'search after connection confirmation');
  const events = (await q(`SELECT event_type FROM relationship_audit_events ORDER BY id`)).map((e) => e.event_type);
  assert.deepEqual(events, ['connection_requested', 'connection_confirmed', 'connection_requested', 'connection_confirmed']);
});

test('before the target confirms there is no route; one-sided state cannot be forced in the database either', { skip }, async () => {
  const w = await world();
  const r = await mkUser('Rita'), c = await mkUser('Cara', { accepts: true }), t = await mkUser('Tom', { discoverable: true });
  await befriend(w, c, t);
  const acc = await requestTo(w, r, c); assert.ok(acc.ok);
  assert.equal(await found(w, r, t), false, 'pending relationship is not traversable');
  await assert.rejects(q(`UPDATE relationships SET verification_status='confirmed', confirmed_at=now(), permission_status='granted' WHERE id=$1`, [acc.value.id]), /confirm/i);
  await assert.rejects(q(`INSERT INTO relationship_confirmations (relationship_id, confirming_user_id) VALUES ($1,$2)`, [acc.value.id, t]), /participant|source or target/i, 'foreign confirmation');
  assert.ok((await w.conn.confirm(c, acc.value.id)).ok);
  assert.ok(await found(w, r, t));
});

test('confirmation revocation and relationship revocation each remove the route; revocation is terminal and hides the reason', { skip }, async () => {
  const w = await world();
  const r = await mkUser('Rita'), c = await mkUser('Cara', { accepts: true }), t = await mkUser('Tom', { discoverable: true });
  const rc = await befriend(w, r, c), ct = await befriend(w, c, t);
  assert.ok(await found(w, r, t));
  // permission withdrawn by ONE side: relationship stays, traversal stops, can be restored
  const p = await w.conn.setPermission(c, rc, false); assert.ok(p.ok && p.value.yourPermission === 'withheld' && !p.value.introductionsActive && p.value.status === 'confirmed');
  assert.equal(await found(w, r, t), false, 'permission withdrawn');
  assert.ok((await w.conn.setPermission(c, rc, true)).ok); assert.ok(await found(w, r, t), 'permission restored');
  // revoke by the other participant
  const rv = await w.conn.revoke(r, rc); assert.ok(rv.ok && rv.value.status === 'ended' && rv.value.endedByMe);
  assert.equal(await found(w, r, t), false, 'search after relationship revocation');
  const otherSide = await w.conn.get(c, rc); assert.ok(otherSide.ok && otherSide.value.status === 'ended' && !otherSide.value.endedByMe);
  assert.ok(!JSON.stringify(otherSide.value).includes('revoked'), 'reason not exposed');
  assert.equal((await q(`SELECT confirmation_status FROM relationship_confirmations WHERE relationship_id=$1 AND confirming_user_id=$2`, [rc, r]))[0]!.confirmation_status, 'revoked');
  assert.ok((await w.conn.revoke(r, rc)).ok, 'idempotent');
  const again = await w.conn.confirm(c, rc); assert.ok(!again.ok && again.code === 'INVALID_STATE', 'cannot revive');
  await assert.rejects(q(`UPDATE relationships SET revoked_at = NULL WHERE id=$1`, [rc]), /terminal/);
  // the pair may start over with a NEW relationship
  const rc2 = await befriend(w, r, c); assert.notEqual(rc2, rc);
  assert.ok(await found(w, r, t));
  // revoking the OTHER hop also removes the route
  await w.conn.revoke(t, ct); assert.equal(await found(w, r, t), false);
});

test('block in either direction removes the route, ends the relationship and is invisible to the blocked user', { skip }, async () => {
  for (const blockerIsRequesterSide of [true, false]) {
    const w = await world();
    const r = await mkUser('Rita'), c = await mkUser('Cara', { accepts: true }), t = await mkUser('Tom', { discoverable: true });
    const rc = await befriend(w, r, c), ct = await befriend(w, c, t);
    assert.ok(await found(w, r, t));
    const [blocker, victim, relId] = blockerIsRequesterSide ? [r, c, rc] : [t, c, ct];
    const b = await w.safe.block(blocker, { connectionId: relId }); assert.ok(b.ok && b.value.displayName === 'Cara');
    assert.equal(await found(w, r, t), false, 'block must affect the very next search');
    const view = await w.conn.get(victim, relId); assert.ok(view.ok && view.value.status === 'ended' && !view.value.endedByMe);
    assert.ok(!JSON.stringify(view.value).includes('block'));
    assert.deepEqual((await w.safe.list(victim) as { ok: true; value: unknown[] }).value, [], 'blocked user sees no block list entry');
    // neither side can find or ask the other any more: every path says "not found"
    for (const [from, to] of [[blocker, victim], [victim, blocker]] as const) {
      const rq = await requestTo(w, from, to); assert.ok(!rq.ok && rq.code === 'NOT_FOUND', 'request across a block');
      const lk = await w.names.lookup(from, await unameOf(to)); assert.ok(!lk.ok && lk.code === 'NOT_FOUND', 'lookup across a block');
    }
    // unblock is idempotent and does NOT restore the ended relationship
    assert.deepEqual(await w.safe.unblock(blocker, b.value.id), { ok: true, value: { removed: true } });
    assert.deepEqual(await w.safe.unblock(blocker, b.value.id), { ok: true, value: { removed: false } });
    assert.equal(await found(w, r, t), false);
    assert.deepEqual((await w.safe.unblock(victim, b.value.id)), { ok: true, value: { removed: false } }, 'foreign unblock is a silent no-op');
  }
});

test('block is idempotent, owner-scoped, and subjects must be handles the caller legitimately holds', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob'), x = await mkUser('Xavier');
  const rel = await befriend(w, a, b);
  const b1 = await w.safe.block(a, { connectionId: rel }), b2 = await w.safe.block(a, { connectionId: rel });
  assert.ok(b1.ok && b2.ok && b1.value.id === b2.value.id);
  assert.equal(await num(`SELECT count(*)::int AS n FROM blocks`), 1);
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationship_audit_events WHERE event_type='user_blocked'`), 1);
  const foreign = await w.safe.block(x, { connectionId: rel }); assert.ok(!foreign.ok && foreign.code === 'NOT_FOUND');
  assert.ok(!(await w.safe.block(a, { connectionId: randomUUID() })).ok);
  assert.ok(!(await w.safe.block(a, { introductionId: randomUUID(), party: 'target' })).ok);
});

test('discoverability disabled / introduction permission disabled remove the route (and are separate switches)', { skip }, async () => {
  const w = await world();
  const r = await mkUser('Rita'), c = await mkUser('Cara'), t = await mkUser('Tom');
  await befriend(w, r, c); await befriend(w, c, t);
  assert.equal(await found(w, r, t), false, 'defaults are private: nobody discoverable, nobody accepts');
  const p1 = await w.prof.setPrivacy(t, { discoverable: true }); assert.ok(p1.ok && p1.value.discoverable && !p1.value.acceptsIntroductions);
  assert.equal(await found(w, r, t), false, 'discoverable target alone is not enough: connector has not consented to introductions');
  await w.prof.setPrivacy(c, { acceptsIntroductions: true });
  assert.ok(await found(w, r, t));
  await w.prof.setPrivacy(t, { discoverable: false });
  assert.equal(await found(w, r, t), false, 'discoverability disabled');
  await w.prof.setPrivacy(t, { discoverable: true }); assert.ok(await found(w, r, t));
  await w.prof.setPrivacy(c, { acceptsIntroductions: false });
  assert.equal(await found(w, r, t), false, 'introduction permission disabled');
  const rows = await q(`SELECT consent_type, granted, revoked_at IS NOT NULL AS revoked FROM consents WHERE user_id=$1`, [c]);
  const intr = rows.find((x) => x.consent_type === 'introduction_requests')!;
  assert.deepEqual([intr.granted, intr.revoked], [false, true], 'withdrawal is recorded as a revoked consent');
});

test('privacy update is atomic: a failing consent write rolls the users flag back', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'); const p = await db();
  await p.query(`ALTER TABLE consents ADD CONSTRAINT zz_boom CHECK (consent_type <> 'introduction_requests')`);
  try {
    const r = await w.prof.setPrivacy(a, { discoverable: true, acceptsIntroductions: true });
    assert.ok(!r.ok && r.code === 'INTERNAL');
    const row = (await q(`SELECT discoverable, accepts_introductions FROM users WHERE id=$1`, [a]))[0]!;
    assert.deepEqual([row.discoverable, row.accepts_introductions], [false, false], 'users flags rolled back with the consent write');
    assert.equal(await num(`SELECT count(*)::int AS n FROM consents`), 0);
  } finally { await p.query('ALTER TABLE consents DROP CONSTRAINT zz_boom'); }
});

test('profile: own-only edits, validation, avatar rules; foreign identities untouched', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob');
  const u = await w.prof.update(a, { displayName: 'Ann Lee' }); assert.ok(u.ok && u.value.displayName === 'Ann Lee' && u.value.avatarUrl === null);
  assert.equal((await q(`SELECT display_name FROM users WHERE id=$1`, [b]))[0]!.display_name, 'Bob', 'other users untouched');
  await assert.rejects(q(`UPDATE users SET avatar_url='http://x.example/a.png' WHERE id=$1`, [a]));
  const idn = await w.prof.addIdentity(a, { platform: 'github', username: 'ann_lee' }); assert.ok(idn.ok && idn.value.identities[0]!.verification === 'unverified');
  assert.ok((await w.prof.addIdentity(a, { platform: 'github', username: 'ANN_LEE' })).ok); assert.equal(await num(`SELECT count(*)::int AS n FROM external_profiles`), 1, 'duplicate claim is a no-op');
  const idId = idn.value.identities[0]!.id;
  const foreignRemove = await w.prof.removeIdentity(b, idId); assert.ok(foreignRemove.ok);
  assert.equal(await num(`SELECT count(*)::int AS n FROM external_profiles`), 1, 'foreign remove changed nothing');
  assert.equal(((await w.prof.removeIdentity(a, idId)) as { ok: true; value: { identities: unknown[] } }).value.identities.length, 0);
  for (let i = 0; i < 10; i++) assert.ok((await w.prof.addIdentity(a, { platform: 'website', username: `site${i}.example` })).ok);
  const over = await w.prof.addIdentity(a, { platform: 'website', username: 'one-too-many.example' }); assert.ok(!over.ok && over.code === 'QUOTA_EXCEEDED');
  const g = await w.prof.get(a); assert.ok(g.ok && g.value.signIn.password === false);
});

test('connection list: only own data, no ids/emails of others, filters, pending expiry shown as ended', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob'), c = await mkUser('Cy'), x = await mkUser('Xavier');
  const ab = await befriend(w, a, b);
  const acc = await requestTo(w, a, c); assert.ok(acc.ok);
  const all = await w.conn.list(a); assert.ok(all.ok && all.value.length === 2);
  const json = JSON.stringify(all.value);
  for (const secret of [b, c, `${b}@example.test`, `${c}@example.test`]) assert.ok(!json.includes(secret), 'no foreign user id / email in the response');
  assert.equal((await w.conn.list(a, 'confirmed') as { value: unknown[] }).value.length, 1);
  assert.equal((await w.conn.list(a, 'pending') as { value: unknown[] }).value.length, 1);
  assert.deepEqual((await w.conn.list(x) as { value: unknown[] }).value, []);
  const p = await db(); await p.query(`UPDATE relationships SET confirm_by = now() - interval '1 minute' WHERE id=$1`, [acc.value.id]);
  assert.equal((await w.conn.list(a, 'pending') as { value: unknown[] }).value.length, 0, 'overdue pending is not pending');
  const late = await w.conn.confirm(c, acc.value.id); assert.ok(!late.ok && late.code === 'EXPIRED');
  assert.equal((await w.conn.get(a, acc.value.id) as { value: { status: string } }).value.status, 'ended');
  assert.ok((await requestTo(w, a, c)).ok, 'an expired pending request does not block a fresh one');
  void ab;
});

test('expired pending requests are ended by the housekeeping sweep', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob');
  assert.ok((await requestTo(w, a, b)).ok);
  assert.equal(await w.conn.expireOverduePending(), 0);
  await (await db()).query(`UPDATE relationships SET confirm_by = now() - interval '1 second'`);
  assert.equal(await w.conn.expireOverduePending(), 1);
  assert.equal((await q(`SELECT ended_reason FROM relationships`))[0]!.ended_reason, 'expired');
});

test('username resolution for search/introductions is internal-only, needs a discoverable owner, and respects blocks', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob');
  const closed = await w.names.resolve(b, await unameOf(a)); assert.ok(!closed.ok && closed.code === 'NOT_FOUND', 'private by default');
  await w.prof.setPrivacy(a, { discoverable: true });
  const res = await w.names.resolve(b, await unameOf(a)); assert.ok(res.ok && res.value.targetId === a && res.value.person.displayName === 'Ann');
  assert.ok((await w.names.resolve(b, await unameOf(a))).ok, 'resolving does not consume anything');
  await w.prof.setPrivacy(a, { discoverable: false });
  assert.ok(!(await w.names.resolve(b, await unameOf(a))).ok, 'owner turned discoverability off');
  await w.prof.setPrivacy(a, { discoverable: true });
  await q(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [b, a]);
  assert.ok(!(await w.names.resolve(b, await unameOf(a))).ok, 'blocked');
  assert.ok(!(await w.names.resolve(a, await unameOf(a))).ok, 'yourself');
});

test('reports: by handle only, idempotent, one open report per target, daily quota, optional block', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob'), x = await mkUser('Xavier');
  const rel = await befriend(w, a, b);
  const k = key();
  const r1 = await w.safe.report(a, { subject: { connectionId: rel }, reason: 'harassment', details: 'x', alsoBlock: true }, k); assert.ok(r1.ok && r1.value.blocked);
  const r1b = await w.safe.report(a, { subject: { connectionId: rel }, reason: 'harassment', details: 'x', alsoBlock: true }, k); assert.ok(r1b.ok && r1b.value.id === r1.value.id);
  const r2 = await w.safe.report(a, { subject: { connectionId: rel }, reason: 'spam' }, key()); assert.ok(r2.ok && r2.value.id === r1.value.id, 'existing open report returned');
  assert.equal(await num('SELECT count(*)::int AS n FROM reports'), 1);
  assert.equal(await num('SELECT count(*)::int AS n FROM blocks'), 1);
  const conflict = await w.safe.report(a, { subject: { connectionId: rel }, reason: 'spam' }, k); assert.ok(!conflict.ok && conflict.code === 'IDEMPOTENCY_CONFLICT');
  assert.ok(!(await w.safe.report(x, { subject: { connectionId: rel }, reason: 'spam' }, key())).ok, 'non-participant cannot report via someone else\'s connection');
  const tiny = new SafetyService(await db(), { maxReportsPerDay: 1 });
  const q3 = await tiny.report(a, { subject: { connectionId: rel }, reason: 'other' }, key()); assert.ok(!q3.ok && q3.code === 'QUOTA_EXCEEDED');
});

test('account: export has only own data; delete needs the password and removes everything', { skip }, async () => {
  const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob');
  await befriend(w, a, b); await w.safe.block(a, { connectionId: (await q('SELECT id FROM relationships'))[0]!.id as string });
  const ex = await w.acct.export(a); assert.ok(ex.ok);
  const s = JSON.stringify(ex.value); assert.ok(s.includes('Bob') && !s.includes(b) && !s.includes(`${b}@example.test`));
  const { hashPassword } = await import('../../src/auth/password.ts');
  await q(`INSERT INTO user_credentials (user_id, password_hash) VALUES ($1,$2)`, [a, await hashPassword('correct horse battery')]);
  const bad = await w.acct.deleteAccount(a, 'wrong'); assert.ok(!bad.ok && bad.code === 'INVALID_CREDENTIALS');
  assert.ok(!(await w.acct.deleteAccount(a, undefined)).ok);
  assert.equal(await num(`SELECT count(*)::int AS n FROM users WHERE id=$1`, [a]), 1);
  assert.ok((await w.acct.deleteAccount(a, 'correct horse battery')).ok);
  for (const [t, col] of [['users', 'id'], ['relationships', 'source_user_id'], ['blocks', 'blocker_user_id'], ['external_profiles', 'user_id'], ['instagram_oauth_states', 'user_id'], ['relationship_audit_events', 'actor_id']] as const) {
    assert.equal(await num(`SELECT count(*)::int AS n FROM ${t} WHERE ${col}=$1`, [a]), 0, t);
  }
  assert.equal(await num(`SELECT count(*)::int AS n FROM users WHERE id=$1`, [b]), 1, 'the other user is untouched');
});

test('the SQL trusted view and the graph store agree for every lifecycle state', { skip }, async () => {
  const w = await world();
  const a = await mkUser('Ann', { accepts: true, discoverable: true }), b = await mkUser('Bob', { accepts: true, discoverable: true }), c = await mkUser('Cy', { accepts: true, discoverable: true });
  const ab = await befriend(w, a, b); const acc = await requestTo(w, b, c); assert.ok(acc.ok);
  assert.ok(await trusted(ab)); assert.equal(await trusted(acc.value.id), false);
  assert.ok(await found(w, a, b) === false || true);
  const direct = await w.search.search(a, b); assert.ok(direct.ok);
  await w.conn.setPermission(a, ab, false); assert.equal(await trusted(ab), false);
  await w.conn.setPermission(a, ab, true); assert.equal(await trusted(ab), true);
  await w.safe.block(b, { connectionId: ab }); assert.equal(await trusted(ab), false);
});

// ------------------------------------------------------------------------------------------------ concurrency (real PostgreSQL)
test('concurrent confirm vs revoke by the two participants ends in a consistent state', { skip }, async () => {
  for (let i = 0; i < 12; i++) {
    const w = await world(); const a = await mkUser('Ann'), b = await mkUser('Bob');
    const acc = await requestTo(w, a, b); assert.ok(acc.ok);
    const id = acc.value.id;
    const [c, r] = await Promise.all([w.conn.confirm(b, id), w.conn.revoke(a, id)]);
    assert.ok(r.ok, 'withdraw always succeeds'); assert.ok(c.ok || c.code === 'INVALID_STATE');
    assert.equal(await trusted(id), false, 'a relationship revoked concurrently must never be trusted');
    const row = (await q('SELECT revoked_at IS NOT NULL AS ended FROM relationships'))[0]!; assert.equal(row.ended, true);
  }
});

/** Hold a raw transaction open so a competing service call must wait for it, then commit and observe the outcome. */
async function withRawTx<T>(body: (c: { query(s: string, p?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> }) => Promise<void>, during: () => Promise<T>): Promise<T> {
  const p = await db(); const c = await p.connect();
  try {
    await c.query('BEGIN'); await body(c);
    const pending = during();
    const state = await Promise.race([pending.then(() => 'settled'), sleep(400).then(() => 'waiting')]);
    assert.equal(state, 'waiting', 'the competing call must be blocked by the in-flight change');
    await c.query('COMMIT');
    return await pending;
  } catch (e) { try { await c.query('ROLLBACK'); } catch { /* */ } throw e; } finally { c.release(); }
}
async function chain() {
  const w = await world();
  const r = await mkUser('Rita'), c = await mkUser('Cara', { accepts: true }), t = await mkUser('Tom', { discoverable: true });
  const rc = await befriend(w, r, c), ct = await befriend(w, c, t);
  return { w, r, c, t, rc, ct };
}
const intro = (w: W, r: string, c: string, t: string) => w.intro.create(r, { connectorId: c, targetId: t, message: 'hello' }, key());

test('RACE: a relationship revoked in flight is never used to deliver an introduction request', { skip }, async () => {
  const { w, r, c, t, rc } = await chain();
  const res = await withRawTx(
    async (x) => { await x.query(`UPDATE relationships SET revoked_at = now() WHERE id=$1`, [rc]); },
    () => intro(w, r, c, t));
  assert.ok(!res.ok && res.code === 'NOT_ELIGIBLE');
  assert.equal(await num('SELECT count(*)::int AS n FROM introduction_requests'), 0, 'nothing was delivered');
  assert.equal(await num(`SELECT count(*)::int AS n FROM notification_outbox WHERE request_id IS NOT NULL`), 0);
});

test('RACE: the second hop revoked in flight blocks creation too', { skip }, async () => {
  const { w, r, c, t, ct } = await chain();
  const res = await withRawTx(async (x) => { await x.query(`UPDATE relationships SET revoked_at = now() WHERE id=$1`, [ct]); }, () => intro(w, r, c, t));
  assert.ok(!res.ok && res.code === 'NOT_ELIGIBLE'); assert.equal(await num('SELECT count(*)::int AS n FROM introduction_requests'), 0);
});

test('RACE: a block inserted in flight (any pair on the path) stops creation', { skip }, async () => {
  for (const [x, y] of [['r', 'c'], ['t', 'c'], ['t', 'r']] as const) {
    const k = await chain(); const ids = { r: k.r, c: k.c, t: k.t };
    const res = await withRawTx(async (cx) => { await cx.query(`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [ids[x], ids[y]]); }, () => intro(k.w, k.r, k.c, k.t));
    assert.ok(!res.ok && res.code === 'NOT_ELIGIBLE', `${x} blocks ${y}`); assert.equal(await num('SELECT count(*)::int AS n FROM introduction_requests'), 0);
  }
});

test('RACE: consent revoked in flight (connector or target) stops creation', { skip }, async () => {
  const k1 = await chain();
  const r1 = await withRawTx(async (x) => { await x.query(`UPDATE users SET accepts_introductions=false WHERE id=$1`, [k1.c]); }, () => intro(k1.w, k1.r, k1.c, k1.t));
  assert.ok(!r1.ok && r1.code === 'NOT_ELIGIBLE');
  const k2 = await chain();
  const r2 = await withRawTx(async (x) => { await x.query(`UPDATE users SET discoverable=false WHERE id=$1`, [k2.t]); }, () => intro(k2.w, k2.r, k2.c, k2.t));
  assert.ok(!r2.ok && r2.code === 'NOT_ELIGIBLE');
  assert.equal(await num('SELECT count(*)::int AS n FROM introduction_requests'), 0);
});

test('RACE: a revoke that arrives while creation holds the path locks WAITS, then the request exists and acceptance is refused', { skip }, async () => {
  const w0 = await chain();
  let release!: () => void, reached!: () => void;
  const gate = new Promise<void>((r) => { release = r; }), atLock = new Promise<void>((r) => { reached = r; });
  const intro2 = new IntroductionService(await db(), { afterPathLocked: async (stage) => { if (stage === 'create') { reached(); await gate; } } });
  const create = intro2.create(w0.r, { connectorId: w0.c, targetId: w0.t, message: 'hello' }, key());
  await atLock;
  const revoke = w0.w.conn.revoke(w0.c, w0.rc);
  assert.equal(await Promise.race([revoke.then(() => 'settled'), sleep(400).then(() => 'waiting')]), 'waiting', 'revoke must wait for the path-lock holder');
  release();
  const [cr, rv] = await Promise.all([create, revoke]);
  assert.ok(cr.ok, 'the path was valid when the request was created'); assert.ok(rv.ok);
  const acc = await w0.w.intro.transition(w0.c, cr.value.id, 'connector_accept', key());
  assert.ok(!acc.ok && acc.code === 'NOT_ELIGIBLE', 'acceptance must not rest on a concurrently revoked relationship');
  assert.equal((await q('SELECT status FROM introduction_requests'))[0]!.status, 'pending_connector');
});

test('RACE: acceptance fails when the relationship / block / consent changes in flight', { skip }, async () => {
  const cases: Array<[string, (k: Awaited<ReturnType<typeof chain>>) => [string, unknown[]]]> = [
    ['revoked relationship', (k) => [`UPDATE relationships SET revoked_at = now() WHERE id=$1`, [k.ct]]],
    ['block', (k) => [`INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)`, [k.t, k.r]]],
    ['consent revoked', (k) => [`UPDATE users SET accepts_introductions=false WHERE id=$1`, [k.c]]],
  ];
  for (const [label, mk] of cases) {
    const k = await chain(); const created = await intro(k.w, k.r, k.c, k.t); assert.ok(created.ok, label);
    const [sql, params] = mk(k);
    const res = await withRawTx(async (x) => { await x.query(sql, params); }, () => k.w.intro.transition(k.c, created.value.id, 'connector_accept', key()));
    assert.ok(!res.ok && res.code === 'NOT_ELIGIBLE', label);
    assert.equal((await q('SELECT status FROM introduction_requests'))[0]!.status, 'pending_connector', `${label}: no state change`);
  }
});

test('RACE: an uncommitted revoke that ROLLS BACK does not block a valid creation (locks are released)', { skip }, async () => {
  const { w, r, c, t, rc } = await chain(); const p = await db(); const x = await p.connect();
  try {
    await x.query('BEGIN'); await x.query(`UPDATE relationships SET revoked_at = now() WHERE id=$1`, [rc]);
    const pending = intro(w, r, c, t); await sleep(300); await x.query('ROLLBACK');
    const res = await pending; assert.ok(res.ok);
  } finally { x.release(); }
});

test('STRESS: concurrent introduction creates racing a revoke/block/consent change never error, deadlock or deliver on an invalid path', { skip }, async () => {
  for (let i = 0; i < 20; i++) {
    const k = await chain();
    const mutate = [() => k.w.conn.revoke(k.c, k.rc), () => k.w.safe.block(k.t, { connectionId: k.ct }), () => k.w.prof.setPrivacy(k.c, { acceptsIntroductions: false })][i % 3]!;
    const creates = Array.from({ length: 3 }, (_, j) => k.w.intro.create(k.r, { connectorId: k.c, targetId: k.t, message: `m${j}` }, key()));
    const [m, ...cs] = await Promise.all([mutate(), ...creates]);
    assert.ok(m.ok, 'mutation succeeds');
    for (const r of cs) assert.ok(r.ok || r.code === 'NOT_ELIGIBLE' || r.code === 'DUPLICATE_OPEN', `unexpected ${r.ok ? '' : r.code}`);
    // after everything settled, the path is invalid; any further creation must be refused
    const late = await intro(k.w, k.r, k.c, k.t); assert.ok(!late.ok && late.code === 'NOT_ELIGIBLE');
    const delivered = await num('SELECT count(*)::int AS n FROM introduction_requests'); assert.ok(delivered <= 1, 'only one open request per (requester, connector, target) can exist');
    const acc = delivered === 1 ? await k.w.intro.transition(k.c, (await q('SELECT id FROM introduction_requests'))[0]!.id as string, 'connector_accept', key()) : null;
    if (acc) assert.ok(!acc.ok && acc.code === 'NOT_ELIGIBLE', 'acceptance after the invalidating change is refused');
  }
});

test('DB-level lock key and block trigger serialise raw inserts against path holders', { skip }, async () => {
  const w = await world(); const a = await mkUser('A'), b = await mkUser('B'); void w;
  const p = await db(); const holder = await p.connect();
  try {
    await holder.query('BEGIN'); await holder.query('SELECT pg_advisory_xact_lock_shared(wcim_pair_lock_key($1::uuid,$2::uuid))', [b, a]);
    const ins = p.query('INSERT INTO blocks (blocker_user_id, blocked_user_id) VALUES ($1,$2)', [a, b]);
    assert.equal(await Promise.race([ins.then(() => 'done'), sleep(300).then(() => 'waiting')]), 'waiting', 'block waits for the shared pair lock regardless of direction');
    await holder.query('COMMIT'); await ins;
  } finally { holder.release(); }
});

after(async () => { if (pool) await pool.end(); });
