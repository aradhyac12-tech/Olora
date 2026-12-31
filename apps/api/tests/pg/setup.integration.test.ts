// Slice 5.8: the steps a member must finish after signing in: confirm the email, confirm a phone number, add a password.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, q, num, closeDb, world, type Member } from './trustHarness.ts';

/** The harness signs members up with a password and a confirmed email; a Google member has neither, so take them away. */
const googleStyle = async (...ms: Member[]) => { for (const m of ms) { await q(`DELETE FROM user_credentials WHERE user_id = $1`, [m.id]); await q(`DELETE FROM contact_verifications WHERE user_id = $1`, [m.id]); } };

after(closeDb);

test('setup: a Google-style member with nothing done is asked for all three, and finishing them one by one completes it', { skip }, async () => {
  const w = await world({ tg: true }); const ana = await w.member('Ana'); await googleStyle(ana);
  let s = (await w.expect(200, ana, 'GET', '/v1/account/setup')).setup;
  assert.deepEqual([s.email.required, s.phone.required, s.password.required, s.complete], [true, true, true, false]);
  assert.equal(s.email.done, false); assert.equal(s.phone.hasNumber, false); assert.equal(s.password.done, false);
  // email
  await w.expect(201, ana, 'POST', '/v1/contact/code', {});
  await w.expect(200, ana, 'POST', '/v1/contact/verify', { code: w.lastCode(ana.email) });
  // phone, through Telegram (no text provider here)
  await w.expect(200, ana, 'PUT', '/v1/contact/phone', { phone: '+919876543210' });
  await q(`UPDATE user_contacts SET verified_at = now() WHERE user_id = $1`, [ana.id]);
  s = (await w.expect(200, ana, 'GET', '/v1/account/setup')).setup;
  assert.equal(s.email.done, true); assert.equal(s.phone.done, true); assert.equal(s.complete, false, 'the password is still missing');
  // password
  await w.expect(201, ana, 'POST', '/v1/account/password/code', {});
  const code = w.lastCode(ana.email);
  await w.refused(400, 'INVALID_INPUT', ana, 'POST', '/v1/account/password/add', { code, password: 'short' });
  await w.refused(422, 'CODE_INVALID', ana, 'POST', '/v1/account/password/add', { code: code === '000000' ? '111111' : '000000', password: 'a-long-enough-password' });
  s = (await w.expect(200, ana, 'POST', '/v1/account/password/add', { code, password: 'a-long-enough-password' })).setup;
  assert.equal(s.password.done, true); assert.equal(s.complete, true);
  assert.equal(await num(`SELECT count(*)::int AS n FROM user_credentials WHERE user_id = '${ana.id}' AND password_hash LIKE 'scrypt$%'`), 1, 'only a hash is stored');
  await w.refused(422, 'CODE_INVALID', ana, 'POST', '/v1/account/password/add', { code, password: 'another-long-password' }); // the code is single use
  await w.refused(409, 'ALREADY_EXISTS', ana, 'POST', '/v1/account/password/code', {}); // already has one
});

test('setup: a step is required only when the server can deliver it, so nobody is locked out', { skip }, async () => {
  const w = await world({ mail: false, text: false }); const bo = await w.member('Bo'); await googleStyle(bo);
  const s = (await w.expect(200, bo, 'GET', '/v1/account/setup')).setup;
  assert.deepEqual([s.email.required, s.phone.required, s.password.required, s.complete], [false, false, false, true]);
  await w.refused(503, 'DELIVERY_UNAVAILABLE', bo, 'POST', '/v1/account/password/code', {});
});

test('setup: a code for a password cannot be used for anything else, and is bound to the account email', { skip }, async () => {
  const w = await world({}); const cy = await w.member('Cy'); const di = await w.member('Di'); await googleStyle(cy, di);
  await w.expect(201, cy, 'POST', '/v1/account/password/code', {});
  const code = w.lastCode(cy.email);
  await w.refused(422, 'CODE_INVALID', cy, 'POST', '/v1/contact/verify', { code }); // not an email-confirmation code
  await w.refused(422, 'CODE_INVALID', di, 'POST', '/v1/account/password/add', { code, password: 'a-long-enough-password' }); // someone else's code
  assert.equal(await num(`SELECT count(*)::int AS n FROM user_credentials WHERE user_id = '${di.id}'`), 0);
  await w.refused(401, 'UNAUTHENTICATED', null, 'GET', '/v1/account/setup');
});
