// Administrator tools: who becomes an administrator, who can read contact details, and what blocking does.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { world, q, num, closeDb, skip, type Member, type World } from './trustHarness.ts';
import { grantListedAdmins } from '../../src/admin/grant.ts';

after(closeDb);
const OWNER = 'owner@example.test';
/** A stand-in for Google: the token is the address it vouches for. */
const google = async (token: string) => token.startsWith('g:')
  ? { provider: 'supabase', subject: `sub-${token.slice(2)}`, email: token.slice(2), emailVerified: true, viaGoogle: true, displayName: 'Google Person' }
  : token.startsWith('x:') ? { provider: 'supabase', subject: `sub-${token.slice(2)}`, email: token.slice(2), emailVerified: false, viaGoogle: true, displayName: 'Unproven' } : null;
const gated = () => world({ oauth: google, adminEmails: [OWNER] });
const roles = (email: string) => num(`SELECT count(*)::int AS n FROM staff_roles s JOIN users u ON u.id = s.user_id WHERE u.email = $1 AND s.role = 'admin'`, [email]);
async function googleSignIn(w: World, email: string): Promise<Member> {
  const s = await w.expect(200, null, 'POST', '/v1/auth/oauth/supabase', { accessToken: `g:${email}` });
  const me = (await q(`SELECT id FROM users WHERE email = $1`, [email]))[0]!;
  return { id: String(me.id), token: s.token, email, name: 'Google Person', username: '' };
}

test('admin: a listed address becomes administrator by signing in with Google, and only then', { skip }, async () => {
  const w = await gated();
  const other = await googleSignIn(w, 'someone@example.test');
  assert.equal(await roles('someone@example.test'), 0);
  const unproven = await w.call(null, 'POST', '/v1/auth/oauth/supabase', { accessToken: `x:${OWNER}` });
  assert.notEqual(unproven.status, 200);
  assert.equal(await roles(OWNER), 0);
  const owner = await googleSignIn(w, OWNER);
  assert.equal(await roles(OWNER), 1);
  await googleSignIn(w, OWNER);
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'staff_role_granted' AND subject_id = $1`, [owner.id]), 1);
  assert.deepEqual((await w.expect(200, owner, 'GET', '/v1/trust')).trust.access.staffRoles, ['admin']);
  await w.expect(404, other, 'GET', `/v1/admin/members/${owner.id}`);
});

test('admin: an email-and-password account with a listed address is never promoted', { skip }, async () => {
  const w = await gated();
  const squatter = await w.member('Squatter', { email: OWNER });
  assert.equal(await grantListedAdmins(w.p, [OWNER]), 0);
  const r = await w.call(null, 'POST', '/v1/auth/oauth/supabase', { accessToken: `g:${OWNER}` });
  assert.notEqual(r.status, 200, 'Google sign-in must not take over a password account');
  assert.equal(await roles(OWNER), 0);
  await w.expect(404, squatter, 'POST', '/v1/admin/members/search', {});
});

test('admin: an existing Google account is promoted at start-up when its address is listed', { skip }, async () => {
  const w = await world({ oauth: google });
  await googleSignIn(w, OWNER);
  assert.equal(await roles(OWNER), 0);
  assert.equal(await grantListedAdmins(w.p, [OWNER]), 1);
  assert.equal(await grantListedAdmins(w.p, [OWNER]), 0);
  assert.equal(await roles(OWNER), 1);
});

test('contact number: validated, private to its owner, exported, and erased with the account', { skip }, async () => {
  const w = await world();
  const a = await w.member('Asha'), b = await w.member('Binu');
  await w.expect(401, null, 'GET', '/v1/contact/phone');
  assert.equal((await w.expect(200, a, 'GET', '/v1/contact/phone')).contact.phone, null);
  for (const bad of ['98765 43210', 'call me', '+0123456789', '+12', '+1234567890123456', '+44 20 7946 0958', '+1 415 555 0132', '+91 22 2345 6789', '+91 98765 4321', '+91 98765 432100', '+996 55512345', '+996 5551234567', '+996 055 512 345', '+7 701 234 5678']) await w.refused(400, 'INVALID_INPUT', a, 'PUT', '/v1/contact/phone', { phone: bad });
  assert.equal((await w.expect(200, a, 'PUT', '/v1/contact/phone', { phone: '+91 (98765) 43-210' })).contact.phone, '+919876543210');
  assert.equal((await w.expect(200, b, 'GET', '/v1/contact/phone')).contact.phone, null);
  await w.connect(a, b);
  for (const url of ['/v1/connections', `/v1/profiles/${a.username}`, '/v1/trust']) assert.ok(!(await w.call(b, 'GET', url)).text.includes('9876543210'), url);
  assert.ok((await w.call(a, 'GET', '/v1/account/export')).text.includes('+919876543210'));
  await w.expect(200, a, 'PUT', '/v1/contact/phone', { phone: null });
  assert.equal(await num(`SELECT count(*)::int AS n FROM user_contacts`), 0);
  assert.equal((await w.expect(200, a, 'PUT', '/v1/contact/phone', { phone: '00996 (555) 12-34-56' })).contact.phone, '+996555123456');
  await w.expect(200, a, 'POST', '/v1/account/delete', { confirm: 'delete my account', password: 'correct horse battery' });
  assert.equal(await num(`SELECT count(*)::int AS n FROM user_contacts`), 0);
});

test('members: administrators only; the list carries no contact details; opening a member is recorded', { skip }, async () => {
  const w = await world();
  const admin = await w.staff('Admin', 'admin'), mod = await w.staff('Mod', 'moderator'), a = await w.member('Asha', { email: 'asha.k@example.test' }), b = await w.member('Binu');
  await w.expect(200, a, 'PUT', '/v1/contact/phone', { phone: '+919812345678' });
  for (const who of [a, mod]) {
    await w.expect(404, who, 'POST', '/v1/admin/members/search', {});
    await w.expect(404, who, 'GET', `/v1/admin/members/${b.id}`);
    await w.expect(404, who, 'POST', `/v1/admin/members/${b.id}/block`, { reason: 'x'.repeat(30) });
    await w.expect(404, who, 'POST', `/v1/admin/members/${b.id}/unblock`, { reason: 'because' });
  }
  await w.expect(401, null, 'POST', '/v1/admin/members/search', {});
  const all = await w.call(admin, 'POST', '/v1/admin/members/search', {});
  assert.equal(all.status, 200); assert.equal(all.json.result.total, 4); assert.equal(all.json.result.members.length, 4);
  assert.ok(!all.text.includes('example.test') && !all.text.includes('9812345678'));
  const ids = async (query: string) => (await w.expect(200, admin, 'POST', '/v1/admin/members/search', { query })).result.members.map((m: { id: string }) => m.id);
  for (const query of ['asha', `@${a.username}`, 'asha.k@example.test', '+91 98123 45678', '345678']) assert.deepEqual(await ids(query), [a.id], query);
  assert.deepEqual(await ids('%'), []);
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE metadata::text ILIKE '%asha%' OR metadata::text LIKE '%98123%'`), 0);
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'admin_contact_viewed'`), 0);
  const d = (await w.expect(200, admin, 'GET', `/v1/admin/members/${a.id}`)).member;
  assert.equal(d.email, 'asha.k@example.test'); assert.equal(d.phone, '+919812345678'); assert.equal(d.emailConfirmed, false); assert.equal(d.you, false);
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type = 'admin_contact_viewed' AND actor_id = $1 AND subject_id = $2`, [admin.id, a.id]), 1);
  await w.expect(404, admin, 'GET', '/v1/admin/members/00000000-0000-4000-8000-000000000000');
});

test('blocking: the member keeps only the decision, appeal and exit; invitations stop; unblocking restores access', { skip }, async () => {
  const w = await world();
  const admin = await w.staff('Admin', 'admin'), admin2 = await w.staff('Second', 'admin'), a = await w.member('Asha'), b = await w.member('Binu');
  await w.connect(a, b);
  await w.expect(201, a, 'POST', '/v1/invites', {});
  await w.refused(403, 'CONFLICT_OF_INTEREST', admin, 'POST', `/v1/admin/members/${admin.id}/block`, { reason: 'x'.repeat(30) });
  await w.refused(403, 'FORBIDDEN', admin, 'POST', `/v1/admin/members/${admin2.id}/block`, { reason: 'x'.repeat(30) });
  await w.refused(400, 'INVALID_INPUT', admin, 'POST', `/v1/admin/members/${a.id}/block`, { reason: 'too short' });
  await w.refused(409, 'INVALID_STATE', admin, 'POST', `/v1/admin/members/${a.id}/unblock`, { reason: 'not blocked' });
  await w.expect(200, admin, 'POST', `/v1/admin/members/${a.id}/block`, { reason: 'Repeatedly pretending to be another person.' });
  await w.refused(409, 'INVALID_STATE', admin, 'POST', `/v1/admin/members/${a.id}/block`, { reason: 'Repeatedly pretending to be another person.' });
  assert.equal(await num(`SELECT count(*)::int AS n FROM invite_links WHERE owner_id = $1 AND revoked_at IS NULL`, [a.id]), 0);
  for (const [method, url] of [['GET', '/v1/connections'], ['POST', '/v1/invites'], ['GET', '/v1/contact/phone'], ['GET', '/v1/notifications']] as const)
    await w.refused(403, 'ACCOUNT_RESTRICTED', a, method, url, method === 'POST' ? {} : undefined);
  const mine = (await w.expect(200, a, 'GET', '/v1/moderation/me')).moderation;
  assert.equal(mine.restrictions[0].kind, 'suspend_permanent');
  assert.equal(mine.decisions[0].reason, 'Repeatedly pretending to be another person.');
  await w.expect(200, a, 'GET', '/v1/account/export');
  await w.expect(201, a, 'POST', '/v1/appeals', { actionId: mine.decisions[0].actionId, reason: 'That account is also mine, honestly.' });
  const listed = (await w.expect(200, admin, 'POST', '/v1/admin/members/search', { blockedOnly: true })).result;
  assert.deepEqual(listed.members.map((m: { id: string }) => m.id), [a.id]); assert.equal(listed.blockedTotal, 1);
  const seen = (await w.expect(200, admin, 'GET', `/v1/admin/members/${a.id}`)).member;
  assert.equal(seen.blocked.kind, 'suspend_permanent'); assert.equal(seen.appeals.length, 1);
  await w.expect(200, admin, 'POST', `/v1/admin/members/${a.id}/unblock`, { reason: 'Checked: both accounts are theirs.' });
  await w.expect(200, a, 'GET', '/v1/connections');
  // temporary
  await w.expect(200, admin, 'POST', `/v1/admin/members/${a.id}/block`, { reason: 'Spam', days: 7 });
  const temp = (await w.expect(200, admin, 'GET', `/v1/admin/members/${a.id}`)).member;
  assert.equal(temp.blocked.kind, 'suspend_temporary'); assert.ok(new Date(temp.blocked.until).getTime() > Date.now() + 6 * 86_400_000);
  await w.refused(403, 'ACCOUNT_RESTRICTED', a, 'GET', '/v1/connections');
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type IN ('admin_member_blocked','admin_member_unblocked') AND subject_id = $1`, [a.id]), 3);
});

test('blocking: deleting a permanently blocked account does not let the same address join again', { skip }, async () => {
  const w = await world();
  const admin = await w.staff('Admin', 'admin'), a = await w.member('Asha', { email: 'again@example.test' });
  await w.expect(200, admin, 'POST', `/v1/admin/members/${a.id}/block`, { reason: 'Repeatedly pretending to be another person.' });
  await w.expect(200, a, 'POST', '/v1/account/delete', { confirm: 'delete my account', password: 'correct horse battery' });
  const r = await w.call(null, 'POST', '/v1/auth/register', { email: 'again@example.test', password: 'correct horse battery', displayName: 'Asha' });
  assert.notEqual(r.status, 201);
});

test('access: an administrator makes and unmakes admins and reviewers; nobody else can, nobody can do it for themselves, and one administrator always stays', { skip }, async () => {
  const w = await world({ policy: true, findable: true }), boss = await w.staff('Boss Admin', 'admin'), rev = await w.staff('Rita Reviewer', 'identity_reviewer'), sam = await w.member('Sam Member'), eve = await w.member('Eve Member');
  const set = (as: typeof boss, who: typeof boss, role: string, on: boolean) => w.call(as, 'POST', `/v1/admin/members/${who.id}/role`, { role, on }), roles = async (who: typeof boss) => (await w.expect(200, who, 'GET', '/v1/trust')).trust.access.staffRoles;
  for (const as of [sam, rev]) assert.equal((await set(as, eve, 'admin', true)).status, 404, 'not an administrator'); assert.equal((await set(sam, sam, 'admin', true)).status, 404); assert.ok((await set(boss, boss, 'admin', false)).status >= 400, 'not for oneself'); assert.ok((await set(boss, sam, 'moderator', true)).status >= 400, 'only these two roles');
  assert.deepEqual((await w.expect(200, boss, 'POST', `/v1/admin/members/${sam.id}/role`, { role: 'identity_reviewer', on: true })).member, { isAdmin: false, isReviewer: true }); assert.deepEqual(await roles(sam), ['identity_reviewer']); await w.expect(200, sam, 'GET', '/v1/review/checks'); assert.equal((await w.call(sam, 'POST', '/v1/admin/members/search', {})).status, 404, 'a reviewer sees no contact details');
  await w.expect(200, boss, 'POST', `/v1/admin/members/${sam.id}/role`, { role: 'identity_reviewer', on: true }); // twice changes nothing
  const staff = (await w.expect(200, boss, 'POST', '/v1/admin/members/search', { staffOnly: true })).result; assert.equal(staff.staffTotal, 3); assert.deepEqual(staff.members.map((m: { isAdmin: boolean; isReviewer: boolean }) => [m.isAdmin, m.isReviewer]).filter((x: boolean[]) => x[1]).length, 2);
  // two administrators remove each other at the same moment: one stays
  await w.expect(200, boss, 'POST', `/v1/admin/members/${eve.id}/role`, { role: 'admin', on: true }); const both = await Promise.all([set(boss, eve, 'admin', false), set(eve, boss, 'admin', false)]); assert.deepEqual(both.map((x) => x.status).sort(), [200, 404]); assert.equal(await num(`SELECT count(*)::int AS n FROM staff_roles WHERE role = 'admin'`), 1);
  const left = both[0]!.status === 200 ? boss : eve; await w.expect(200, left, 'POST', `/v1/admin/members/${sam.id}/role`, { role: 'identity_reviewer', on: false }); assert.deepEqual(await roles(sam), []); assert.equal((await w.call(sam, 'GET', '/v1/review/checks')).status, 404, 'ends at once');
  await w.expect(200, left, 'POST', `/v1/admin/members/${sam.id}/block`, { reason: 'test block', days: 7 }); assert.ok((await set(left, sam, 'identity_reviewer', true)).status >= 400, 'nobody who is blocked');
  assert.equal(await num(`SELECT count(*)::int AS n FROM trust_audit_events WHERE event_type IN ('staff_role_granted','staff_role_revoked') AND actor_id IS NOT NULL`), 4, 'every change is recorded once');
});
