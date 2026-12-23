// Email codes before sign-in, password reset and change, passkeys: the real app, services and PostgreSQL.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { after, test } from 'node:test';
import { PgRateLimiter } from '../../src/social/pgRateLimit.ts';
import { runRetention } from '../../src/growth/retention.ts';
import { SoftwareAuthenticator } from './softwareAuthenticator.ts';
import { closeDb, db, num, q, skip, world, type Member, type World } from './trustHarness.ts';

after(async () => { await closeDb(); });
const RP = 'olora.test', ORIGIN = 'https://olora.test', APP = 'android:apk-key-hash:' + Buffer.alloc(32, 7).toString('base64url');
const make = (o: Parameters<typeof world>[0] = {}) => world({ security: { passkeys: { rpId: RP, origins: [ORIGIN, APP] } }, ...o });
const PW = 'correct horse battery', NEW = 'a different long password';
/** The limits are per address and kept in the database; tests move the clock instead of waiting. */
const later = () => q(`UPDATE auth_codes SET sent_at = sent_at - interval '5 minutes'`);
const wrong = (code: string) => (code === '000000' ? '000001' : '000000');
async function signUp(w: World, email: string, name = 'Asha'): Promise<Member> {
  const t = await w.expect(202, null, 'POST', '/v1/auth/signup/start', { email, password: PW, displayName: name });
  const s = await w.expect(201, null, 'POST', '/v1/auth/signup/verify', { ticket: t.ticket, code: w.lastCode(email) });
  return { id: s.userId, token: s.token, email, name, username: '' };
}
const login = (w: World, email: string, password: string) => w.call(null, 'POST', '/v1/auth/login', { email, password });

test('sign-up: no account until the code is confirmed; the address is then confirmed and the session works', { skip }, async () => {
  const w = await make();
  assert.deepEqual(await w.expect(200, null, 'GET', '/v1/auth/options'), { emailCodes: true, passwordSignup: true, passkeys: { rpId: RP }, profileRequired: false });
  await w.refused(409, 'CODE_REQUIRED', null, 'POST', '/v1/auth/register', { email: 'a@people.test', password: PW, displayName: 'Skip The Code' });
  const t = await w.expect(202, null, 'POST', '/v1/auth/signup/start', { email: ' A@People.test ', password: PW, displayName: ' Asha ' });
  assert.match(t.ticket, /^[A-Za-z0-9_-]{43}$/); assert.equal(await num(`SELECT count(*) AS n FROM users`), 0);
  assert.equal((await login(w, 'a@people.test', PW)).status, 401);
  const stored = (await q(`SELECT * FROM auth_codes`))[0]!;
  const code = w.lastCode('a@people.test');
  assert.ok(!JSON.stringify(stored).includes(code) && !JSON.stringify(stored).includes(t.ticket) && !JSON.stringify(stored).includes(PW), 'nothing stored in the clear');
  await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/signup/verify', { ticket: t.ticket, code: wrong(code) });
  await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/signup/verify', { ticket: 'x'.repeat(43), code });
  const s = await w.expect(201, null, 'POST', '/v1/auth/signup/verify', { ticket: t.ticket, code });
  assert.equal((await w.expect(200, { id: s.userId, token: s.token } as Member, 'GET', '/v1/me')).userId, s.userId);
  assert.equal(await num(`SELECT count(*) AS n FROM contact_verifications WHERE user_id = $1 AND method = 'email_code'`, [s.userId]), 1);
  assert.equal((await q(`SELECT display_name FROM users`))[0]!.display_name, 'Asha');
  await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/signup/verify', { ticket: t.ticket, code }); // single use
  assert.equal((await login(w, 'a@people.test', PW)).status, 200);
});

test('sign-up: five guesses, expiry, and a new code', { skip }, async () => {
  const w = await make(), email = 'b@people.test';
  const t = await w.expect(202, null, 'POST', '/v1/auth/signup/start', { email, password: PW, displayName: 'B' });
  const first = w.lastCode(email);
  for (let i = 0; i < 5; i++) await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/signup/verify', { ticket: t.ticket, code: wrong(first) });
  await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/signup/verify', { ticket: t.ticket, code: first });
  await w.refused(429, 'COOLDOWN', null, 'POST', '/v1/auth/code/resend', { ticket: t.ticket });
  await later(); await w.expect(202, null, 'POST', '/v1/auth/code/resend', { ticket: t.ticket }); await w.accountSecurity.settled();
  await q(`UPDATE auth_codes SET expires_at = now() - interval '1 second'`);
  await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/signup/verify', { ticket: t.ticket, code: w.lastCode(email) });
  await later(); await w.expect(202, null, 'POST', '/v1/auth/code/resend', { ticket: t.ticket }); await w.accountSecurity.settled();
  await w.expect(201, null, 'POST', '/v1/auth/signup/verify', { ticket: t.ticket, code: w.lastCode(email) });
  await w.refused(410, 'EXPIRED', null, 'POST', '/v1/auth/code/resend', { ticket: 'y'.repeat(43) });
});

test('sign-up: an address that already has an account is answered like any other, and told only by email', { skip }, async () => {
  const w = await make(), email = 'c@people.test';
  await signUp(w, email); await later(); w.outbox.length = 0;
  const known = await w.expect(202, null, 'POST', '/v1/auth/signup/start', { email, password: NEW, displayName: 'Intruder' });
  const fresh = await w.expect(202, null, 'POST', '/v1/auth/signup/start', { email: 'nobody@people.test', password: NEW, displayName: 'New' });
  assert.deepEqual(Object.keys(known), Object.keys(fresh)); assert.equal(known.expiresInSeconds, fresh.expiresInSeconds);
  assert.equal(w.outbox.filter((m) => m.to === email).length, 1); assert.match(w.outbox[0]!.text, /already has one/); assert.doesNotMatch(w.outbox[0]!.text, /\b\d{6}\b/);
  await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/signup/verify', { ticket: known.ticket, code: '123456' });
  assert.equal((await login(w, email, PW)).status, 200); assert.equal((await login(w, email, NEW)).status, 401);
});

test('sign-up: a second person using the same address cannot replace the first one’s pending password', { skip }, async () => {
  const w = await make(), email = 'victim@people.test';
  const mine = await w.expect(202, null, 'POST', '/v1/auth/signup/start', { email, password: PW, displayName: 'Real' }); const myCode = w.lastCode(email);
  await later();
  const theirs = await w.expect(202, null, 'POST', '/v1/auth/signup/start', { email, password: NEW, displayName: 'Other' }); const theirCode = w.lastCode(email);
  if (theirCode !== myCode) await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/signup/verify', { ticket: mine.ticket, code: theirCode });
  await w.expect(201, null, 'POST', '/v1/auth/signup/verify', { ticket: mine.ticket, code: myCode });
  assert.equal((await login(w, email, PW)).status, 200); assert.equal((await login(w, email, NEW)).status, 401);
  await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/signup/verify', { ticket: theirs.ticket, code: theirCode });
});

test('limits per address, bad input, closed sign-up and mail failures', { skip }, async () => {
  const w = await make(), email = 'd@people.test', body = { email, password: PW, displayName: 'D' };
  for (const bad of [{ ...body, password: 'short' }, { ...body, email: 'nope' }, { ...body, displayName: '  ' }, { ...body, password: email }]) await w.refused(400, 'INVALID_INPUT', null, 'POST', '/v1/auth/signup/start', bad);
  await w.refused(400, 'INVALID_INPUT', null, 'POST', '/v1/auth/signup/start', { ...body, role: 'admin' });
  w.failMail(true); await w.refused(503, 'DELIVERY_UNAVAILABLE', null, 'POST', '/v1/auth/signup/start', body); w.failMail(false);
  await w.expect(202, null, 'POST', '/v1/auth/signup/start', body); // the failed try did not use up the wait
  await w.refused(429, 'COOLDOWN', null, 'POST', '/v1/auth/signup/start', body);
  for (let i = 1; i < 8; i++) { await later(); await w.expect(202, null, 'POST', '/v1/auth/signup/start', body); }
  await later(); await w.refused(429, 'QUOTA_EXCEEDED', null, 'POST', '/v1/auth/signup/start', body);
  await q(`UPDATE auth_codes SET created_at = now() - interval '25 hours'`); await runRetention(await db());
  assert.equal(await num(`SELECT count(*) AS n FROM auth_codes`), 0);

  const closed = await world({ security: { passwordSignup: false } });
  await closed.refused(403, 'SIGNUP_DISABLED', null, 'POST', '/v1/auth/signup/start', body);
  const none = await world({ mail: false, security: {} });
  assert.equal((await none.expect(200, null, 'GET', '/v1/auth/options')).emailCodes, false);
  await none.refused(503, 'DELIVERY_UNAVAILABLE', null, 'POST', '/v1/auth/password/forgot', { email });
  await none.expect(201, null, 'POST', '/v1/auth/register', { email, password: PW, displayName: 'As before' });
});

test('password reset: every session and passkey goes; unknown and Google-only addresses answer the same', { skip }, async () => {
  const w = await make({ oauth: async () => ({ subject: 'g-1', email: 'g@people.test', emailVerified: true, displayName: 'G', viaGoogle: true }) });
  const a = await signUp(w, 'e@people.test'); await w.expect(200, null, 'POST', '/v1/auth/oauth/supabase', { accessToken: 'x'.repeat(40) });
  const key = new SoftwareAuthenticator(RP, ORIGIN);
  const o = await w.expect(200, a, 'POST', '/v1/account/passkeys/options', { password: PW });
  await w.expect(201, a, 'POST', '/v1/account/passkeys', { ticket: o.ticket, response: key.create(o.options), name: 'Phone' });
  await later(); await w.accountSecurity.settled(); w.outbox.length = 0;

  const real = await w.expect(202, null, 'POST', '/v1/auth/password/forgot', { email: 'E@people.test' });
  const google = await w.expect(202, null, 'POST', '/v1/auth/password/forgot', { email: 'g@people.test' });
  const nobody = await w.expect(202, null, 'POST', '/v1/auth/password/forgot', { email: 'nobody@people.test' });
  await w.accountSecurity.settled();
  for (const x of [google, nobody]) assert.deepEqual(Object.keys(x), Object.keys(real));
  assert.deepEqual(w.outbox.map((m) => m.to).sort(), ['e@people.test', 'g@people.test']);
  assert.match(w.outbox.find((m) => m.to === 'g@people.test')!.text, /signs in with Google/);
  for (const x of [google, nobody]) await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/password/reset', { ticket: x.ticket, code: '123456', password: NEW });

  const code = w.lastCode('e@people.test');
  await w.refused(400, 'INVALID_INPUT', null, 'POST', '/v1/auth/password/reset', { ticket: real.ticket, code, password: 'short' }); // costs no guess
  await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/signup/verify', { ticket: real.ticket, code }); // a reset code is not a sign-up code
  const s = await w.expect(200, null, 'POST', '/v1/auth/password/reset', { ticket: real.ticket, code, password: NEW });
  await w.refused(401, 'UNAUTHENTICATED', a, 'GET', '/v1/me');
  await w.expect(200, { ...a, token: s.token }, 'GET', '/v1/me');
  assert.equal((await login(w, a.email, PW)).status, 401); assert.equal((await login(w, a.email, NEW)).status, 200);
  assert.equal(await num(`SELECT count(*) AS n FROM passkeys`), 0);
  await w.refused(422, 'CODE_INVALID', null, 'POST', '/v1/auth/password/reset', { ticket: real.ticket, code, password: PW });
  await w.accountSecurity.settled(); assert.match(w.outbox.at(-1)!.subject, /password was changed/);
});

test('changing the password keeps this device and signs out the others', { skip }, async () => {
  const w = await make(), a = await signUp(w, 'f@people.test');
  const other = { ...a, token: (await login(w, a.email, PW)).json.token as string };
  await w.refused(401, 'UNAUTHENTICATED', null, 'POST', '/v1/account/password', { currentPassword: PW, newPassword: NEW });
  await w.refused(401, 'INVALID_CREDENTIALS', a, 'POST', '/v1/account/password', { currentPassword: 'not it, not at all', newPassword: NEW });
  await w.refused(422, 'PASSWORD_SAME', a, 'POST', '/v1/account/password', { currentPassword: PW, newPassword: PW });
  await w.refused(400, 'INVALID_INPUT', a, 'POST', '/v1/account/password', { currentPassword: PW, newPassword: 'short' });
  assert.equal((await w.expect(200, a, 'POST', '/v1/account/password', { currentPassword: PW, newPassword: NEW })).signedOut, 1);
  await w.expect(200, a, 'GET', '/v1/me'); await w.refused(401, 'UNAUTHENTICATED', other, 'GET', '/v1/me');
  assert.equal((await login(w, a.email, NEW)).status, 200);
});

test('passkeys: add after proving it is you, sign in without a username, remove', { skip }, async () => {
  const w = await make(), a = await signUp(w, 'h@people.test'), b = await signUp(w, 'i@people.test');
  await w.refused(403, 'REAUTH_REQUIRED', a, 'POST', '/v1/account/passkeys/options', {});
  await w.refused(401, 'INVALID_CREDENTIALS', a, 'POST', '/v1/account/passkeys/options', { password: 'not it, not at all' });
  for (const origin of [ORIGIN, APP]) {
    const key = new SoftwareAuthenticator(RP, origin);
    const o = await w.expect(200, a, 'POST', '/v1/account/passkeys/options', { password: PW });
    assert.equal(o.options.rp.id, RP); assert.equal(o.options.authenticatorSelection.userVerification, 'required'); assert.equal(o.options.authenticatorSelection.residentKey, 'required');
    const response = key.create(o.options);
    await w.refused(422, 'PASSKEY_FAILED', b, 'POST', '/v1/account/passkeys', { ticket: o.ticket, response, name: 'Stolen' }); // somebody else's challenge
    await w.expect(201, a, 'POST', '/v1/account/passkeys', { ticket: o.ticket, response, name: origin === APP ? 'Android phone' : '' });
    await w.refused(422, 'PASSKEY_FAILED', a, 'POST', '/v1/account/passkeys', { ticket: o.ticket, response, name: 'Replay' });
    const ask = await w.expect(200, null, 'POST', '/v1/auth/passkey/options', {});
    assert.deepEqual(ask.options.allowCredentials, []);
    const answer = key.get(ask.options);
    const s = await w.expect(200, null, 'POST', '/v1/auth/passkey/verify', { ticket: ask.ticket, response: answer });
    assert.equal(s.userId, a.id); await w.expect(200, { ...a, token: s.token }, 'GET', '/v1/me');
    await w.refused(422, 'PASSKEY_FAILED', null, 'POST', '/v1/auth/passkey/verify', { ticket: ask.ticket, response: answer }); // replay
  }
  const list = (await w.expect(200, a, 'GET', '/v1/account/security')).security;
  assert.deepEqual([list.password, list.google, list.passkeys.map((p: { name: string }) => p.name)], [true, false, ['Passkey', 'Android phone']]);
  assert.ok(list.passkeys[0].lastUsedAt && !('publicKey' in list.passkeys[0]));
  assert.equal((await w.expect(200, b, 'GET', '/v1/account/security')).security.passkeys.length, 0);
  assert.equal((await w.expect(200, a, 'GET', '/v1/account/export')).passkeys.length, 2);
  await w.refused(404, 'NOT_FOUND', b, 'DELETE', `/v1/account/passkeys/${list.passkeys[0].id}`);
  await w.expect(200, a, 'DELETE', `/v1/account/passkeys/${list.passkeys[0].id}`);
  assert.equal(await num(`SELECT count(*) AS n FROM passkeys`), 1);
});

test('passkeys: what is refused', { skip }, async () => {
  const w = await make(), a = await signUp(w, 'j@people.test');
  const add = async (key: SoftwareAuthenticator, bad: Parameters<SoftwareAuthenticator['create']>[1]) => {
    const o = await w.expect(200, a, 'POST', '/v1/account/passkeys/options', { password: PW });
    return w.call(a, 'POST', '/v1/account/passkeys', { ticket: o.ticket, response: key.create(o.options, bad), name: 'x' });
  };
  for (const bad of [{ origin: 'https://evil.test' }, { origin: 'https://olora.test.evil.test' }, { rpId: 'evil.test' }, { challenge: 'b'.repeat(43) }, { flags: 0x41 /* not verified */ }]) {
    assert.equal((await add(new SoftwareAuthenticator(RP, ORIGIN), bad)).status, 422, JSON.stringify(bad));
  }
  const key = new SoftwareAuthenticator(RP, ORIGIN); assert.equal((await add(key, {})).status, 201);
  const attempt = async (bad: Parameters<SoftwareAuthenticator['get']>[1]) => {
    const ask = await w.expect(200, null, 'POST', '/v1/auth/passkey/options', {});
    return w.call(null, 'POST', '/v1/auth/passkey/verify', { ticket: ask.ticket, response: key.get(ask.options, bad) });
  };
  assert.equal((await attempt({})).status, 200);
  const stranger = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  for (const bad of [{ origin: 'https://evil.test' }, { rpId: 'evil.test' }, { challenge: 'b'.repeat(43) }, { flags: 0x01 }, { key: stranger }, { userHandle: Buffer.from('someone else').toString('base64url') }, { counter: 1 /* went backwards */ }]) {
    if (bad.counter === 1) await q(`UPDATE passkeys SET counter = 50`);
    const r = await attempt(bad); assert.equal(r.status, 422, JSON.stringify(Object.keys(bad))); assert.equal(r.json.error.code, 'PASSKEY_FAILED');
  }
  await w.refused(422, 'PASSKEY_FAILED', null, 'POST', '/v1/auth/passkey/verify', { ticket: 'z'.repeat(43), response: {} });
  await q(`UPDATE users SET account_status = 'suspended' WHERE id = $1`, [a.id]).catch(() => {});
  if ((await q(`SELECT account_status FROM users WHERE id = $1`, [a.id]))[0]!.account_status !== 'active') assert.equal((await attempt({ counter: 99 })).status, 422);
  const off = await world({ security: { passkeys: null } });
  await off.refused(404, 'PASSKEYS_OFF', null, 'POST', '/v1/auth/passkey/options', {});
});

test('an account without a password adds a passkey only soon after signing in; ten at most; deleted with the account', { skip }, async () => {
  const w = await make({ oauth: async (tok) => { if (tok.startsWith('down')) throw new Error('unreachable'); return { subject: tok.startsWith('other') ? 'g-3' : 'g-2', email: tok.startsWith('other') ? 'z@people.test' : 'k@people.test', emailVerified: true, displayName: 'K', viaGoogle: !tok.startsWith('github') }; } });
  const s = await w.expect(200, null, 'POST', '/v1/auth/oauth/supabase', { accessToken: 'x'.repeat(40) });
  const g: Member = { id: s.userId, token: s.token, email: 'k@people.test', name: 'K', username: '' };
  await q(`UPDATE auth_sessions SET created_at = now() - interval '25 hours'`);
  await w.refused(403, 'REAUTH_REQUIRED', g, 'POST', '/v1/account/passkeys/options', {});
  // Google can confirm it in place: only the same Google account counts, and it neither signs in, nor out, nor creates anyone
  const G = (t: string) => ({ googleToken: t.padEnd(40, 'x') }), sessions = await num(`SELECT count(*) AS n FROM auth_sessions WHERE revoked_at IS NULL`), people = await num(`SELECT count(*) AS n FROM users`);
  await w.refused(401, 'INVALID_CREDENTIALS', g, 'POST', '/v1/account/passkeys/options', G('other')); await w.refused(401, 'INVALID_CREDENTIALS', g, 'POST', '/v1/account/passkeys/options', G('github'));
  await w.refused(401, 'INVALID_CREDENTIALS', g, 'POST', '/v1/account/passkeys/options', { googleToken: 'short' }); await w.refused(500, 'INTERNAL', g, 'POST', '/v1/account/passkeys/options', G('down'));
  await w.expect(200, null, 'POST', '/v1/auth/oauth/supabase', { accessToken: 'other'.padEnd(40, 'x') }); await w.refused(401, 'INVALID_CREDENTIALS', g, 'POST', '/v1/account/passkeys/options', G('other')); // also when that Google account has its own Olora account
  await w.expect(200, g, 'POST', '/v1/account/passkeys/options', G('mine'));
  assert.equal(await num(`SELECT count(*) AS n FROM auth_sessions WHERE revoked_at IS NULL`), sessions + 1, 'only the other person signed in'); assert.equal(await num(`SELECT count(*) AS n FROM users`), people + 1);
  await w.refused(403, 'REAUTH_REQUIRED', g, 'POST', '/v1/account/passkeys/options', {}); // the proof was for that one request
  await q(`UPDATE auth_sessions SET created_at = now()`);
  for (let i = 0; i < 10; i++) { const o = await w.expect(200, g, 'POST', '/v1/account/passkeys/options', {}); await w.expect(201, g, 'POST', '/v1/account/passkeys', { ticket: o.ticket, response: new SoftwareAuthenticator(RP, ORIGIN).create(o.options), name: `k${i}` }); }
  await w.refused(429, 'QUOTA_EXCEEDED', g, 'POST', '/v1/account/passkeys/options', {});
  await w.expect(200, g, 'POST', '/v1/account/delete', { confirm: 'delete my account' });
  assert.equal(await num(`SELECT count(*) AS n FROM passkeys`), 0);
});

test('guessing one address is slowed down wherever the tries come from', { skip }, async () => {
  const w = await make({ sharedLimiter: new PgRateLimiter(await db()) }); await w.accountSecurity.settled();
  let blocked = 0;
  for (let i = 0; i < 23; i++) {
    const r = await w.app.inject({ method: 'POST', url: '/v1/auth/login', remoteAddress: `10.0.0.${i + 1}`, payload: { email: i % 2 ? 'L@people.test' : 'l@people.test', password: 'guess guess guess' } });
    if (r.statusCode === 429) blocked++; else assert.equal(r.statusCode, 401);
  }
  assert.equal(blocked, 3);
});
