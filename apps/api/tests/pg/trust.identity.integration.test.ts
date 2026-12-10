// Slice 5.3 verification dimensions: contact, identity, affiliation, community signal. Real app + real PostgreSQL. SKIPPED without DATABASE_URL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb, num, q, skip, world, type Member, type World } from './trustHarness.ts';

after(closeDb);
const wrong = (code: string) => (code === '000000' ? '000001' : '000000');
/** Ages the codes past the cooldown and clears the per-route window (a separate control, tested on its own). */
const cool = async () => { await q(`UPDATE verification_codes SET created_at = created_at - interval '2 minutes', expires_at = expires_at - interval '2 minutes'`); await q(`DELETE FROM rate_limit_buckets`); };

test('contact: code is delivered to the account address, stored only as a hash, single use, and verification is its own state', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha');
  const before = (await w.expect(200, a, 'GET', '/v1/trust')).trust;
  assert.equal(before.contact.verified, false); assert.equal(before.identity.status, 'none');
  await w.expect(201, a, 'POST', '/v1/contact/code', {});
  assert.equal(w.outbox.length, 1); assert.equal(w.outbox[0]!.to, a.email);
  const code = w.lastCode(a.email);
  const row = (await q(`SELECT * FROM verification_codes`))[0]!;
  assert.ok(String(row.code_hash).startsWith('scrypt$')); assert.ok(!JSON.stringify(row).includes(`"${code}"`));
  await w.expect(200, a, 'POST', '/v1/contact/verify', { code });
  await w.refused(422, 'CODE_INVALID', a, 'POST', '/v1/contact/verify', { code });
  await w.refused(409, 'ALREADY_EXISTS', a, 'POST', '/v1/contact/code', {});
  const t = (await w.expect(200, a, 'GET', '/v1/trust')).trust;
  assert.equal(t.contact.verified, true); assert.equal(t.contact.method, 'email_code');
  assert.equal(t.identity.status, 'none', 'contact verification never implies an identity check');
  assert.deepEqual(t.affiliations, []);
  const h = (await w.expect(200, a, 'GET', '/v1/trust/history')).history;
  assert.deepEqual(h.map((x: any) => [x.dimension, x.to]), [['contact', 'verified']]);
});

test('contact: cooldown, new code invalidates the old one, five wrong guesses burn it, expiry, and a daily cap', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha');
  await w.expect(201, a, 'POST', '/v1/contact/code', {});
  await w.refused(429, 'COOLDOWN', a, 'POST', '/v1/contact/code', {});
  const first = w.lastCode(a.email); await cool();
  await w.expect(201, a, 'POST', '/v1/contact/code', {});
  const second = w.lastCode(a.email);
  assert.equal(await num(`SELECT count(*)::int AS n FROM verification_codes WHERE consumed_at IS NULL`), 1);
  if (first !== second) await w.refused(422, 'CODE_INVALID', a, 'POST', '/v1/contact/verify', { code: first });
  for (let i = 0; i < 5; i++) await w.call(a, 'POST', '/v1/contact/verify', { code: wrong(second) });
  await w.refused(422, 'CODE_INVALID', a, 'POST', '/v1/contact/verify', { code: second });
  await cool(); await w.expect(201, a, 'POST', '/v1/contact/code', {});
  await q(`UPDATE verification_codes SET created_at = now() - interval '20 minutes', expires_at = now() - interval '1 minute' WHERE consumed_at IS NULL`);
  await w.refused(422, 'CODE_INVALID', a, 'POST', '/v1/contact/verify', { code: w.lastCode(a.email) });
  for (let i = 0; i < 2; i++) { await cool(); await w.expect(201, a, 'POST', '/v1/contact/code', {}); }
  await cool(); await w.refused(429, 'QUOTA_EXCEEDED', a, 'POST', '/v1/contact/code', {});
  assert.equal(await num(`SELECT count(*)::int AS n FROM contact_verifications`), 0);
});

test('contact: without a mail provider nothing is claimed as sent; a failed delivery does not charge the cooldown', { skip }, async () => {
  const off = await world({ mail: false }); const a = await off.member('Asha');
  await off.refused(503, 'DELIVERY_UNAVAILABLE', a, 'POST', '/v1/contact/code', {});
  assert.equal((await off.expect(200, a, 'GET', '/v1/trust')).trust.contact.deliveryAvailable, false);
  assert.equal((await off.expect(200, a, 'GET', '/v1/capabilities')).capabilities.emailDelivery, false);
  const w = await world(); const b = await w.member('Bina');
  w.failMail(true); await w.refused(503, 'DELIVERY_UNAVAILABLE', b, 'POST', '/v1/contact/code', {});
  w.failMail(false); await w.expect(201, b, 'POST', '/v1/contact/code', {});
});

test('contact: a provider-verified Google email counts as contact verification, and only for the account own address', { skip }, async () => {
  const w = await world({ oauth: async () => ({ subject: 'g-1', email: 'gina@people.test', emailVerified: true, displayName: 'Gina', viaGoogle: true }) });
  const s = await w.expect(200, null, 'POST', '/v1/auth/oauth/supabase', { accessToken: 'x'.repeat(40) });
  const t = (await w.expect(200, { token: s.token } as Member, 'GET', '/v1/trust')).trust;
  assert.deepEqual([t.contact.verified, t.contact.method, t.identity.status], [true, 'oauth_provider', 'none']);
});

// ------------------------------------------------------------------------------------------------ identity
const approve = (name: string) => ({ decision: 'approve', method: 'live_video_document_check', checks: ['document_viewed_live', 'person_matches_document', 'name_matches_profile'], expectedName: name, evidenceReference: 'ticket-4711' });
async function checked(w: World, who: Member, reviewer: Member) {
  await w.expect(200, who, 'POST', '/v1/identity/request', {});
  await w.expect(200, reviewer, 'POST', `/v1/review/identity/${who.id}/claim`, {});
  await w.expect(200, reviewer, 'POST', `/v1/review/identity/${who.id}/decision`, approve(who.name));
}

test('identity: unavailable unless a provider or manual review is configured: nothing can be requested or faked', { skip }, async () => {
  const w = await world({ manualReview: false }); const a = await w.member('Asha');
  const t = (await w.expect(200, a, 'GET', '/v1/trust')).trust.identity;
  assert.deepEqual([t.status, t.available, t.reviewMode, t.canRequest], ['none', false, 'unavailable', false]);
  await w.refused(503, 'REVIEW_UNAVAILABLE', a, 'POST', '/v1/identity/request', {});
  assert.equal(await num(`SELECT count(*)::int AS n FROM identity_checks`), 0);
});

test('identity: review needs the role, forbids self-review, requires every check against the current name, and keeps evidence private', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha'), other = await w.member('Oren'), rev = await w.staff('Ravi', 'identity_reviewer'), rev2 = await w.staff('Rhea', 'identity_reviewer');
  await w.expect(200, a, 'POST', '/v1/identity/request', {});
  await w.refused(409, 'INVALID_STATE', a, 'POST', '/v1/identity/request', {});
  await w.refused(404, 'NOT_FOUND', other, 'GET', '/v1/review/identity');
  await w.refused(404, 'NOT_FOUND', other, 'POST', `/v1/review/identity/${a.id}/claim`, {});
  await w.refused(404, 'NOT_FOUND', other, 'GET', `/v1/review/identity/${a.id}/evidence`);
  await w.refused(403, 'FORBIDDEN', rev, 'POST', `/v1/review/identity/${a.id}/decision`, approve('Asha')); // not claimed yet
  await w.expect(200, rev, 'POST', `/v1/review/identity/${a.id}/claim`, {});
  await w.refused(403, 'FORBIDDEN', rev2, 'POST', `/v1/review/identity/${a.id}/decision`, approve('Asha')); // someone else's case
  await w.refused(400, 'INVALID_INPUT', rev, 'POST', `/v1/review/identity/${a.id}/decision`, { ...approve('Asha'), checks: ['document_viewed_live'] });
  await w.refused(409, 'INVALID_STATE', rev, 'POST', `/v1/review/identity/${a.id}/decision`, approve('Someone Else'));
  await w.expect(200, rev, 'POST', `/v1/review/identity/${a.id}/decision`, approve('Asha'));
  const mine = await w.call(a, 'GET', '/v1/trust');
  assert.equal(mine.json.trust.identity.status, 'verified'); assert.equal(mine.json.trust.contact.verified, false, 'identity does not imply contact');
  for (const [who, url] of [[a, '/v1/trust'], [a, '/v1/trust/history'], [a, '/v1/profile'], [a, '/v1/account/export'], [other, '/v1/users/by-username/' + a.username]] as const) {
    const r = await w.call(who, 'GET', url); assert.ok(!r.text.includes('ticket-4711'), `evidence reference leaked by ${url}`);
  }
  assert.equal((await w.expect(200, rev, 'GET', `/v1/review/identity/${a.id}/evidence`)).evidence[0].reference, 'ticket-4711');
  // a reviewer cannot touch their own case
  await w.expect(200, rev, 'POST', '/v1/identity/request', {});
  await w.refused(403, 'CONFLICT_OF_INTEREST', rev, 'POST', `/v1/review/identity/${rev.id}/claim`, {});
  assert.equal((await w.expect(200, rev, 'GET', '/v1/review/identity')).queue.some((x: any) => x.userId === rev.id), false);
});

test('identity: the database itself refuses "verified" without the recorded checks', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha');
  await assert.rejects(q(`INSERT INTO identity_checks (user_id, status) VALUES ($1,'verified')`, [a.id]), /identity_verified_has_evidence/);
});

test('identity: rejection reasons, cooldown, appeal decided by a different reviewer, re-review never auto-verifies', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha'), r1 = await w.staff('Ravi', 'identity_reviewer'), r2 = await w.staff('Rhea', 'identity_reviewer');
  await w.expect(200, a, 'POST', '/v1/identity/request', {});
  await w.expect(200, r1, 'POST', `/v1/review/identity/${a.id}/claim`, {});
  await w.expect(200, r1, 'POST', `/v1/review/identity/${a.id}/decision`, { decision: 'need_info', reasonCode: 'schedule_live_check' });
  await w.expect(200, a, 'POST', '/v1/identity/resubmit', {});
  await w.refused(400, 'INVALID_INPUT', r1, 'POST', `/v1/review/identity/${a.id}/decision`, { decision: 'reject', reasonCode: 'because_i_said' });
  await w.expect(200, r1, 'POST', `/v1/review/identity/${a.id}/decision`, { decision: 'reject', reasonCode: 'name_mismatch' });
  const v = (await w.expect(200, a, 'GET', '/v1/trust')).trust.identity;
  assert.deepEqual([v.status, v.reasonCode, v.canRequest, v.canAppeal], ['rejected', 'name_mismatch', false, true]);
  await w.refused(429, 'COOLDOWN', a, 'POST', '/v1/identity/request', {});
  await w.expect(201, a, 'POST', '/v1/appeals', { subject: 'identity_check', reason: 'My document uses my legal middle name.' });
  await w.refused(409, 'ALREADY_EXISTS', a, 'POST', '/v1/appeals', { subject: 'identity_check', reason: 'My document uses my legal middle name.' });
  assert.equal((await w.expect(200, r1, 'GET', '/v1/moderation/appeals')).appeals.length, 0, 'the original reviewer does not see it');
  const [item] = (await w.expect(200, r2, 'GET', '/v1/moderation/appeals')).appeals;
  await w.refused(403, 'CONFLICT_OF_INTEREST', r1, 'POST', `/v1/moderation/appeals/${item.id}/decision`, { decision: 'upheld', note: 'checked again' });
  const done = await w.expect(200, r2, 'POST', `/v1/moderation/appeals/${item.id}/decision`, { decision: 'upheld', note: 'checked again' });
  assert.equal(done.appeal.effect, 'review_reopened');
  assert.equal((await w.expect(200, a, 'GET', '/v1/trust')).trust.identity.status, 'requested');
});

test('identity: expiry, revocation, name change and history', { skip }, async () => {
  const w = await world(); const a = await w.member('Asha'), b = await w.member('Bela'), c = await w.member('Chen'), rev = await w.staff('Ravi', 'identity_reviewer'), viewer = await w.member('Vik');
  for (const m of [a, b, c]) { await checked(w, m, rev); await w.expect(200, m, 'PUT', '/v1/trust/privacy', { showIdentityCheck: true }); }
  const shows = async (m: Member) => (await w.expect(200, viewer, 'POST', '/v1/discovery/profile', { username: m.username })).profile.evidence.some((e: any) => e.kind === 'identity');
  assert.deepEqual([await shows(a), await shows(b), await shows(c)], [true, true, true]);
  await q(`UPDATE identity_checks SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [a.id]);
  assert.equal(await shows(a), false, 'expired checks vanish from profiles immediately');
  assert.equal((await w.expect(200, a, 'GET', '/v1/trust')).trust.identity.status, 'expired');
  assert.equal((await w.expect(200, a, 'POST', '/v1/identity/request', {})).identity.status, 'requested', 're-verification');
  await w.expect(200, rev, 'POST', `/v1/review/identity/${b.id}/decision`, { decision: 'revoke', reasonCode: 'new_evidence' });
  assert.equal(await shows(b), false);
  await w.expect(200, c, 'PATCH', '/v1/profile', { displayName: 'Somebody Else' });
  assert.equal(await shows(c), false, 'a renamed account loses the check made for the old name');
  const t = (await w.expect(200, c, 'GET', '/v1/trust')).trust.identity;
  assert.deepEqual([t.status, t.reasonCode, t.canAppeal], ['revoked', 'name_changed', false]);
  const h = (await w.expect(200, c, 'GET', '/v1/trust/history')).history.map((x: any) => x.event);
  assert.deepEqual(h, ['auto_revoked', 'approve', 'claim', 'request']);
});

// ------------------------------------------------------------------------------------------------ affiliations
async function institution(w: World, admin: Member, name: string, type: string, domains: string[]) {
  return (await w.expect(201, admin, 'POST', '/v1/institutions', { name, type, domains })).institution.id as string;
}
const affiliationsOf = async (w: World, m: Member) => (await w.expect(200, m, 'GET', '/v1/trust')).trust.affiliations;

test('institutions: only staff admins create them, public mail domains are refused', { skip }, async () => {
  const w = await world(); const user = await w.member('Uma'), admin = await w.staff('Ada', 'admin'), mod = await w.staff('Mo', 'moderator');
  for (const who of [user, mod]) await w.refused(404, 'NOT_FOUND', who, 'POST', '/v1/institutions', { name: 'Fake University', type: 'university', domains: [] });
  await w.refused(400, 'INVALID_INPUT', admin, 'POST', '/v1/institutions', { name: 'Gmail University', type: 'university', domains: ['gmail.com'] });
  await institution(w, admin, 'North University', 'university', ['north.edu']);
  await w.refused(409, 'ALREADY_EXISTS', admin, 'POST', '/v1/institutions', { name: 'north university', type: 'university', domains: [] });
  assert.equal(await num(`SELECT count(*)::int AS n FROM institutions WHERE provenance <> 'unconfirmed' OR name NOT LIKE 'Osh State%'`), 1);
});

test('affiliation by institutional email: accurate label (never "student"), exact domain, one mailbox vouches for one account, hidden until chosen', { skip }, async () => {
  const w = await world(); const admin = await w.staff('Ada', 'admin'), a = await w.member('Asha'), b = await w.member('Bela'), viewer = await w.member('Vik');
  const id = await institution(w, admin, 'North University', 'university', ['north.edu']);
  await w.refused(422, 'NOT_ELIGIBLE', a, 'POST', '/v1/affiliations/email/start', { institutionId: id, email: 'a@evil-north.edu' });
  await w.expect(201, a, 'POST', '/v1/affiliations/email/start', { institutionId: id, email: 'asha@north.edu' });
  await w.expect(200, a, 'POST', '/v1/affiliations/email/verify', { code: w.lastCode('asha@north.edu') });
  const [mine] = await affiliationsOf(w, a);
  assert.deepEqual([mine.label, mine.relation, mine.method, mine.status, mine.visible], ['University email confirmed', 'member', 'institution_email', 'verified', false]);
  assert.ok(!JSON.stringify(await q(`SELECT * FROM affiliations`)).includes('asha@north.edu'), 'only a hash of the institutional address is stored');
  const card = async () => (await w.expect(200, viewer, 'POST', '/v1/discovery/profile', { username: a.username })).profile;
  assert.equal((await card()).evidence.length, 0);
  await w.expect(200, a, 'PUT', `/v1/affiliations/${mine.id}/visibility`, { visible: true });
  assert.equal((await card()).evidence.length, 0, 'a stranger sees a locked profile: affiliations stay hidden');
  await w.connect(viewer, a);
  assert.deepEqual((await card()).evidence.map((e: any) => [e.label, e.detail]), [['University email confirmed', 'North University']], 'once connected, what the owner chose to show is visible');
  await w.expect(201, b, 'POST', '/v1/affiliations/email/start', { institutionId: id, email: 'asha@north.edu' });
  await w.refused(409, 'ALREADY_EXISTS', b, 'POST', '/v1/affiliations/email/verify', { code: w.lastCode('asha@north.edu') });
  await w.refused(404, 'NOT_FOUND', b, 'PUT', `/v1/affiliations/${mine.id}/visibility`, { visible: false });
  await w.refused(404, 'NOT_FOUND', b, 'POST', `/v1/affiliations/${mine.id}/withdraw`, {});
  await q(`UPDATE affiliations SET expires_at = now() - interval '1 second'`);
  assert.equal((await card()).evidence.length, 0, 'expired');
  assert.equal((await affiliationsOf(w, a))[0].status, 'expired');
  await w.expect(200, admin, 'PUT', `/v1/institutions/${id}/status`, { status: 'suspended' });
  assert.ok(!(await w.expect(200, b, 'GET', '/v1/institutions')).institutions.some((i: any) => i.name === 'North University'));
});

test('affiliation by invite code, administrator confirmation and manual review: who may decide, no self-confirmation, revocation', { skip }, async () => {
  const w = await world(); const staff = await w.staff('Ada', 'admin'), reviewer = await w.staff('Ravi', 'identity_reviewer');
  const instAdmin = await w.member('Ines'), a = await w.member('Asha'), b = await w.member('Bela'), c = await w.member('Chen'), otherAdmin = await w.member('Otto');
  const co = await institution(w, staff, 'Acme', 'company', []), other = await institution(w, staff, 'Other Co', 'company', []);
  await w.refused(422, 'NOT_ELIGIBLE', a, 'POST', '/v1/affiliations', { institutionId: co, relation: 'employee', method: 'admin_confirmation' });
  await w.expect(200, staff, 'PUT', `/v1/institutions/${co}/admins`, { username: instAdmin.username, admin: true });
  await w.expect(200, staff, 'PUT', `/v1/institutions/${other}/admins`, { username: otherAdmin.username, admin: true });
  await w.refused(404, 'NOT_FOUND', a, 'PUT', `/v1/institutions/${co}/admins`, { username: a.username, admin: true });
  await w.refused(404, 'NOT_FOUND', a, 'POST', `/v1/institutions/${co}/codes`, { relation: 'employee', expiresInDays: 7 });
  const made = (await w.expect(201, instAdmin, 'POST', `/v1/institutions/${co}/codes`, { relation: 'employee', expiresInDays: 7 })).code;
  assert.ok(!JSON.stringify(await q(`SELECT * FROM institution_invite_codes`)).includes(made.code));
  await w.refused(422, 'CODE_INVALID', instAdmin, 'POST', '/v1/affiliations/redeem', { code: made.code });
  await w.expect(200, a, 'POST', '/v1/affiliations/redeem', { code: made.code });
  await w.refused(422, 'CODE_INVALID', b, 'POST', '/v1/affiliations/redeem', { code: made.code });
  const revoked = (await w.expect(201, instAdmin, 'POST', `/v1/institutions/${co}/codes`, { relation: 'employee', expiresInDays: 7 })).code;
  await w.expect(200, instAdmin, 'POST', `/v1/institution-codes/${revoked.id}/revoke`, {});
  await w.refused(422, 'CODE_INVALID', b, 'POST', '/v1/affiliations/redeem', { code: revoked.code });

  const claim = (await w.expect(201, b, 'POST', '/v1/affiliations', { institutionId: co, relation: 'employee', method: 'admin_confirmation' })).affiliation.id;
  for (const who of [a, otherAdmin, reviewer]) await w.refused(404, 'NOT_FOUND', who, 'POST', `/v1/review/affiliations/${claim}/decision`, { decision: 'approve' });
  await w.expect(200, instAdmin, 'POST', `/v1/review/affiliations/${claim}/decision`, { decision: 'approve' });
  assert.equal((await affiliationsOf(w, b))[0].label, 'Employment affiliation confirmed');

  const own = (await w.expect(201, instAdmin, 'POST', '/v1/affiliations', { institutionId: co, relation: 'staff', method: 'manual_review' })).affiliation.id;
  await w.refused(403, 'CONFLICT_OF_INTEREST', instAdmin, 'POST', `/v1/review/affiliations/${own}/decision`, { decision: 'revoke', reasonCode: 'other' });
  const manual = (await w.expect(201, c, 'POST', '/v1/affiliations', { institutionId: co, relation: 'employee', method: 'manual_review', note: 'Joined in May' })).affiliation.id;
  await w.refused(404, 'NOT_FOUND', instAdmin, 'POST', `/v1/review/affiliations/${manual}/decision`, { decision: 'approve' });
  await w.refused(400, 'INVALID_INPUT', reviewer, 'POST', `/v1/review/affiliations/${manual}/decision`, { decision: 'reject' });
  await w.expect(200, reviewer, 'POST', `/v1/review/affiliations/${manual}/decision`, { decision: 'approve', evidenceReference: 'hr-letter-ref-9' });
  assert.equal((await affiliationsOf(w, c))[0].label, 'Employment affiliation reviewed');
  assert.ok(!(await w.call(c, 'GET', '/v1/trust')).text.includes('hr-letter-ref-9'));
  await w.expect(200, instAdmin, 'POST', `/v1/review/affiliations/${claim}/decision`, { decision: 'revoke', reasonCode: 'no_longer_affiliated' });
  assert.equal((await affiliationsOf(w, b))[0].status, 'revoked');
  assert.equal(await num(`SELECT count(*)::int AS n FROM relationships`), 0, 'sharing an affiliation creates no connection');
});

// ------------------------------------------------------------------------------------------------ community confirmation signal
test('community signal: opt-in, boolean only, ignores unverified or brand-new counterparts, and ends with block or revocation', { skip }, async () => {
  const w = await world(); const t = await w.member('Tara'), friend = await w.member('Fred'), viewer = await w.member('Vik');
  const rel = await w.connect(friend, t);
  await w.expect(200, t, 'PUT', '/v1/privacy', { showTrustCount: true });
  const signal = async () => (await w.expect(200, viewer, 'GET', `/v1/users/by-username/${t.username}`)).user.communityConfirmed;
  assert.equal(await signal(), false, 'a fresh, unverified counterpart does not count (cheap sock puppets)');
  await w.verifyContact(friend); assert.equal(await signal(), false, 'still too new');
  await q(`UPDATE users SET created_at = now() - interval '15 days' WHERE id = $1`, [friend.id]);
  assert.equal(await signal(), true);
  const mine = (await w.expect(200, t, 'GET', '/v1/trust')).trust.community;
  assert.deepEqual([mine.mutuallyConfirmed, mine.signalActive], [1, true]);
  await w.expect(200, friend, 'POST', `/v1/connections/${rel}/revoke`, {});
  assert.equal(await signal(), false);
});
