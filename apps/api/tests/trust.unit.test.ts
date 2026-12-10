// Slice 5.3 rules that need no database: state machine, wording, ranking, input screening, configuration, mail and the restriction gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identityNext, type IdentityStatus, type IdentityAction } from '../src/trust/identity.ts';
import { affiliationLabel, INSTITUTION_TYPES } from '../src/trust/affiliation.ts';
import { containsContactDetails, newToken, sha256, TOKEN_RE } from '../src/trust/common.ts';
import { loadTrustConfig } from '../src/trust/config.ts';
import { resendMailer, consoleMailer, noMailer } from '../src/trust/mailer.ts';
import { explain, nameMatch, rankResults, type Signals } from '../src/discovery/ranking.ts';
import { suppress, rate } from '../src/growth/insights.ts';
import { approximateCount } from '../src/growth/communities.ts';
import { restrictionGate } from '../src/moderation/gate.ts';
import { ActionBody, ImpersonationBody, IdentityDecisionBody, TrustPrivacyBody, RedeemBody } from '../src/contracts/trust.ts';

const STATES: IdentityStatus[] = ['none', 'requested', 'in_review', 'needs_info', 'verified', 'rejected', 'revoked', 'expired', 'withdrawn'];

test('identity: only a reviewed case can become verified, and a verified one can end', () => {
  assert.deepEqual(STATES.filter((s) => identityNext(s, 'approve') === 'verified'), ['in_review']);
  assert.equal(identityNext('verified', 'revoke'), 'revoked');
  assert.equal(identityNext('verified', 'expire'), 'expired');
  assert.equal(identityNext('none', 'request'), 'requested');
  assert.equal(identityNext('verified', 'request'), null);
  for (const action of ['withdraw', 'claim', 'need_info', 'resubmit', 'reject'] as IdentityAction[]) assert.equal(identityNext('verified', action), null, action);
});

test('affiliation wording never turns an email address into current enrolment or employment', () => {
  for (const type of INSTITUTION_TYPES) {
    const label = affiliationLabel(type, 'institution_email');
    assert.match(label, /email/i, type);
    assert.doesNotMatch(label, /student|enrol|employee|employed|staff|current/i, type);
  }
});

test('contact details are detected in free text; ordinary descriptions are not', () => {
  for (const s of ['write to rahul@example.com', 'rahul (at) example', 'see https://example.com/me', 'www.example.com', 'call +91 98765 43210', '9876543210', '(020) 555-0199', 'ｒ＠ｅ．ｃｏｍ']) assert.equal(containsContactDetails(s), true, s);
  for (const s of ['Works on solar inverters in Pune', 'Class of 2019', 'Room 204, building 3', 'Runs the Tuesday study group']) assert.equal(containsContactDetails(s), false, s);
});

test('tokens are 256 random bits and only their hash would be stored', () => {
  const a = newToken(), b = newToken();
  assert.match(a, TOKEN_RE); assert.notEqual(a, b); assert.equal(sha256(a).length, 64); assert.ok(!sha256(a).includes(a));
});

const none: Signals = { exactUsername: false, nameMatch: 'none', sharedAffiliation: null, hasMutualConnection: false, routeAvailable: false, sharedCommunity: null, completeness: 0 };

test('ranking is explained, has no popularity input, and an exact username comes first', () => {
  assert.deepEqual(Object.keys(none).filter((k) => /count|popular|follower|view/i.test(k)), []);
  const all = explain({ ...none, nameMatch: 'exact', sharedAffiliation: 'Example University', routeAvailable: true, hasMutualConnection: true, completeness: 3 });
  assert.equal(all.reasons.length, 4); assert.ok(all.reasons.some((r) => r.includes('Example University')));
  assert.deepEqual(explain({ ...none, completeness: 3 }).reasons, [], 'completeness is only a tie-breaker');
  const ranked = rankResults([{ displayName: 'B', username: 'b', signals: { ...none, nameMatch: 'exact' as const, routeAvailable: true } }, { displayName: 'A', username: 'a', signals: { ...none, exactUsername: true } }]);
  assert.equal(ranked[0]!.username, 'a'); assert.ok(!('score' in ranked[0]!), 'no score leaves the server');
});

test('name matching is case- and spacing-insensitive', () => {
  assert.equal(nameMatch('Rahul  Sharma', 'rahul sharma'), 'exact');
  assert.equal(nameMatch('Rahul Sharma', 'rah'), 'starts');
  assert.equal(nameMatch('Rahul Sharma', 'shar'), 'word');
  assert.equal(nameMatch('Rahul Sharma', 'arm'), 'none');
});

test('small numbers are suppressed, including through percentages; member counts need a threshold and consent', () => {
  assert.equal(suppress(0), 0); assert.equal(suppress(4), '<5'); assert.equal(suppress(5), 5);
  assert.equal(rate(2, 4), null); assert.equal(rate(1, 9), null); assert.equal(rate(0, 9), 0); assert.equal(rate(5, 10), 50);
  assert.equal(approximateCount(9, true), null); assert.equal(approximateCount(12, false), null); assert.equal(approximateCount(12, true), 10);
});

test('configuration: nothing is configured by default and unsafe settings stop the server', () => {
  const d = loadTrustConfig({});
  assert.equal(d.mailer.configured, false); assert.equal(d.identityManualReview, false); assert.equal(d.requireVerifiedContact, false); assert.equal(d.requireAccountSetup, true);
  const r = loadTrustConfig({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_0123456789abc', MAIL_FROM: 'Olora <no-reply@olora.example>' });
  assert.equal(r.mailer.name, 'resend'); assert.equal(r.requireVerifiedContact, true);
  assert.throws(() => loadTrustConfig({ MAIL_PROVIDER: 'console', NODE_ENV: 'production' }), /refused/);
  assert.throws(() => loadTrustConfig({ MAIL_PROVIDER: 'resend' }), /RESEND_API_KEY/);
  assert.throws(() => loadTrustConfig({ MAIL_PROVIDER: 'smtp' }), /MAIL_PROVIDER/);
  assert.throws(() => loadTrustConfig({ IDENTITY_MANUAL_REVIEW: 'yes' }), /true or false/);
  assert.throws(() => loadTrustConfig({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 're_secretvalue1', MAIL_FROM: 'bad' }), (e: Error) => !e.message.includes('re_secretvalue1'));
});

test('mail: the resend adapter sends the documented request and hides response bodies; no provider never pretends', async () => {
  const seen: Array<{ url: string; init: RequestInit }> = [];
  const m = resendMailer({ apiKey: 'k_test', from: 'a@b.example', fetchImpl: (async (url: string, init: RequestInit) => { seen.push({ url, init }); return new Response('{}', { status: 200 }); }) as typeof fetch });
  await m.send({ to: 'x@y.example', subject: 's', text: 't' });
  assert.equal(seen[0]!.url, 'https://api.resend.com/emails'); assert.deepEqual(JSON.parse(String(seen[0]!.init.body)), { from: 'a@b.example', to: ['x@y.example'], subject: 's', text: 't' });
  const failing = resendMailer({ apiKey: 'k_test', from: 'a@b.example', fetchImpl: (async () => new Response('x@y.example is invalid', { status: 422 })) as typeof fetch });
  await assert.rejects(failing.send({ to: 'x@y.example', subject: 's', text: 't' }), (e: Error) => e.message === 'mail_http_422');
  await assert.rejects(noMailer.send({ to: 'x@y.example', subject: 's', text: 't' }));
  let out = ''; await consoleMailer((s) => { out += s; }).send({ to: 'x@y.example', subject: 's', text: 'code 123456' }); assert.match(out, /not delivered/);
});

test('restriction gate: suspended accounts can still read the decision, appeal and leave; introduction suspension still allows refusing', async () => {
  const gate = (suspended: boolean, noIntro: boolean) => restrictionGate({ query: async () => ({ rows: [{ suspended, no_intro: noIntro }] }) } as never);
  const s = gate(true, false);
  for (const [m, p] of [['GET', '/v1/moderation/me'], ['POST', '/v1/appeals'], ['GET', '/v1/account/export'], ['POST', '/v1/account/delete'], ['POST', '/v1/auth/logout']] as const) assert.equal(await s('u', m, p, {}), false, p);
  for (const [m, p] of [['GET', '/v1/connections'], ['POST', '/v1/introductions'], ['POST', '/v1/invites']] as const) assert.equal(await s('u', m, p, {}), true, p);
  const i = gate(false, true);
  assert.equal(await i('u', 'POST', '/v1/introductions', {}), true);
  assert.equal(await i('u', 'POST', '/v1/introductions/x/transitions', { action: 'target_accept' }), true);
  assert.equal(await i('u', 'POST', '/v1/introductions/x/transitions', { action: 'target_decline' }), false);
  assert.equal(await i('u', 'POST', '/v1/offnet/x/respond', { decision: 'decline' }), false);
  assert.equal(await i('u', 'POST', '/v1/invites/redeem', { decision: 'accept' }), true);
  assert.equal(await gate(false, false)('u', 'POST', '/v1/introductions', {}), false);
});

test('contracts reject unknown keys and unsafe values', () => {
  assert.equal(TrustPrivacyBody.safeParse({}).success, false);
  assert.equal(TrustPrivacyBody.safeParse({ findableByName: true, isAdmin: true }).success, false);
  assert.equal(RedeemBody.safeParse({ token: 'short', decision: 'accept' }).success, false);
  assert.equal(IdentityDecisionBody.safeParse({ decision: 'approve', method: 'live_video_document_check', checks: [], expectedName: 'A' }).success, false);
  assert.equal(IdentityDecisionBody.safeParse({ decision: 'approve' }).success, false);
  assert.equal(ActionBody.safeParse({ action: 'suspend_temporary', reason: 'valid reason', days: 365 }).success, false);
  const base = { subject: { username: 'ann.lee' }, reason: 'stolen_photo' };
  assert.equal(ImpersonationBody.safeParse({ ...base, evidenceUrl: 'https://example.com/a' }).success, true);
  for (const evidenceUrl of ['javascript:alert(1)', 'http://example.com', 'https://a b']) assert.equal(ImpersonationBody.safeParse({ ...base, evidenceUrl }).success, false, evidenceUrl);
});
