// Browser e2e: the steps required after sign-in: confirm the email, confirm a mobile number, add a password.
// Usage: node setup.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';
import { audit } from './audit.mjs';

await t.start();
const flag = async (p, on) => assert.equal((await p.page.request.get(`${t.base}/__test/setup?on=${on}`)).status(), 204);
const clean = async (p, label) => { await p.page.waitForTimeout(700); assert.deepEqual(await p.page.evaluate(audit, p.page.viewportSize().width < 700), [], `${p.name}: ${label}`); await t.noSideScroll(p, label); };

// a member who signed up with Google has no password and may not have confirmed their address
const sue = await t.person('setupsue'); await t.register(sue, 'Sue Park', 'sue.park'); await t.see(sue, 'Your network starts with people you know');
assert.equal((await sue.page.request.get(`${t.base}/__test/nopassword?email=${encodeURIComponent(sue.email)}`)).status(), 204);
assert.equal((await sue.page.request.get(`${t.base}/__test/unconfirm?email=${encodeURIComponent(sue.email)}`)).status(), 204);
await flag(sue, 1); await sue.page.reload();

// 1. email
await t.see(sue, 'Confirm your email'); await t.see(sue, 'Step 1 of 3'); assert.equal(await sue.page.locator('.tabs').count(), 0, 'the app is not reachable yet');
await clean(sue, 'email step'); await t.shot(sue, '1-email');
await sue.page.click('button:has-text("Send code")'); await sue.page.waitForSelector('#secEmailForm');
const mail = await t.mailCode(sue, sue.email), wrong = mail === '000000' ? '111111' : '000000';
await sue.page.fill('#sc', wrong); await sue.page.click('#secEmailForm button[type=submit]'); await t.see(sue, 'That code is not right');
await sue.page.fill('#sc', mail); await sue.page.click('#secEmailForm button[type=submit]');

// 2. mobile number
await t.see(sue, 'Confirm your mobile number'); await t.see(sue, 'Step 2 of 3'); assert.equal(await sue.page.locator('button[data-do=rmPhone]').count(), 0, 'the number cannot be removed here');
await sue.page.click('.cc button[data-k=IN]'); await sue.page.locator('#pp').pressSequentially('9876543210'); await sue.page.click('#phoneForm button[type=submit]'); await t.see(sue, 'Confirm this number');
await sue.page.click('button:has-text("Text me a code")'); await sue.page.waitForSelector('#phoneCodeForm');
await sue.page.fill('#pc', await t.mailCode(sue, '+919876543210')); await sue.page.click('#phoneCodeForm button[type=submit]');

// 3. password
await t.see(sue, 'Add a password'); await t.see(sue, 'Step 3 of 3'); await clean(sue, 'password step'); await t.shot(sue, '3-password');
await sue.page.click('button:has-text("Send code")'); await sue.page.waitForSelector('#secPwForm');
const pwCode = await t.mailCode(sue, sue.email);
await sue.page.fill('#sc', pwCode); await sue.page.fill('#np1', 'a-long-enough-password'); await sue.page.fill('#np2', 'something-else-entirely');
await sue.page.click('#secPwForm button[type=submit]'); await t.see(sue, 'do not match');
await sue.page.fill('#np2', 'a-long-enough-password'); await sue.page.click('#secPwForm button[type=submit]');

// done: the app opens, and a reload goes straight in
await t.see(sue, 'Your network starts with people you know'); await sue.page.reload(); await sue.page.waitForSelector('.tabs'); await t.see(sue, 'Your network starts with people you know');
await sue.page.request.get(`${t.base}/__test/setup?on=0`);
await t.stop();
t.done('E2E setup');
