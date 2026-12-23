// Browser e2e: an invitation link is the inviter's own page on the website. A chat's preview shows them, a visitor sees them and accepts in one press, and the secret half never reaches a server.
import assert from 'node:assert/strict';
import * as t from './support.mjs';
import { audit } from './audit.mjs';
await t.start();
const ina = await t.person('inina'), P = ina.page; await t.register(ina, 'Ina Rahmanova', 'ina.rah');
await t.tab(ina, 'Profile'); await P.click('button[data-do=go][data-to=editProfile]'); await P.fill('#ph', 'Paediatrician in Osh'); await P.click('#profForm button[type=submit]'); await t.see(ina, 'Profile saved');
await t.moreWays(ina); await P.click('button.rowlink:has-text("Invitations")'); await P.click('#inviteMakeForm button[type=submit]'); await P.waitForSelector('code.tok');
await t.see(ina, 'What they see:'); await P.waitForSelector('.inviter:has-text("Paediatrician in Osh")'); await t.noSideScroll(ina, 'invitations'); await t.shot(ina, 'invite-create');
const link = (await P.textContent('code.tok')).trim(), token = link.split('#')[1]; assert.match(link, /\/@ina\.rah\/[\w-]{22}#[\w-]{43}$/);

// what a chat app fetches: no script runs and nothing after the # is sent
const res = await fetch(link.split('#')[0]), html = await res.text(); assert.equal(res.status, 200);
for (const s of ['property="og:title" content="Ina Rahmanova invited you to Olora"', 'content="Paediatrician in Osh', 'property="og:image" content="http']) assert.ok(html.includes(s), s); assert.ok(!html.includes(token));

// what a person sees, then one press to the invitation
const nia = await t.person('innia'), N = nia.page, asked = []; N.on('request', (r) => asked.push(r.url())); await N.goto(link); await N.waitForSelector('h1:has-text("Ina Rahmanova")');
assert.ok((await N.getAttribute('#accept', 'href')).endsWith(token)); await N.waitForTimeout(300); assert.deepEqual(await N.evaluate(audit, true), [], 'accessible'); await t.noSideScroll(nia, 'inviter page'); await t.shot(nia, 'invite-page');
assert.ok(!asked.some((u) => u.split('#')[0].includes(token)), 'the secret half is never requested');
await N.click('#accept'); await t.see(nia, 'Ina Rahmanova invited you to Olora'); await N.waitForSelector('#inviteBanner .inviter:has-text("Paediatrician")'); assert.ok(!N.url().includes(token), 'not left in the address bar'); await t.shot(nia, 'invite-signin');
await t.createAccount(nia, 'Nia Guest'); await t.agree(nia); await t.chooseUsername(nia, 'nia.guest');
await N.waitForSelector('#inviteForm .inviter'); await t.shot(nia, 'invite-accept'); await N.click('#inviteForm button[type=submit]'); await t.see(nia, 'Accepted. A connection request was sent');
await t.tab(ina, 'Connections'); await P.click('button[data-do=confirm]'); await P.waitForSelector('.pill.ok:has-text("Connected")');

// used up: the page says so and shows nobody
await N.goto(link); await N.waitForSelector('h1:has-text("no longer open")'); assert.equal(await N.locator('text=Ina').count(), 0);

// ---- the page behind "Copy code" in an email: one tap copies, and the code is requested from nobody
const cp = await t.person('incopy', t.PHONE, { permissions: ['clipboard-read', 'clipboard-write'] }), C = cp.page, seen = []; C.on('request', (r) => seen.push(r.url())); await C.goto(t.base + '/code.html#217284');
await C.waitForSelector('#digits:has-text("217284")'); assert.ok(!C.url().includes('217284')); assert.deepEqual(await C.evaluate(audit, true), []); await C.click('#copy'); await C.waitForSelector('#copy:has-text("Copied")');
assert.equal(await C.evaluate(() => navigator.clipboard.readText()), '217284'); assert.ok(!seen.some((u) => u.split('#')[0].includes('217284')));

// ---- confirming a number with Telegram: one press opens the bot, and coming back shows the result by itself (the bot itself is covered by the API tests)
let verified = false; const own = () => ({ contact: { phone: '+996555123456', verified, deliveryAvailable: false, telegramAvailable: true, pendingCode: null } });
await N.route('**/v1/contact/phone', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: own() }) : r.continue()));
await N.route('**/v1/contact/phone/telegram', (r) => r.fulfill({ status: 201, json: { telegram: { url: t.base + '/robots-tg?start=abc', expiresAt: new Date(Date.now() + 1.8e6).toISOString() } } }));
await N.goto(t.base + '/'); await N.waitForSelector('.tabs'); await t.trust(nia); await N.click('button.v-head[data-k=phone]');
const [bot] = await Promise.all([N.context().waitForEvent('page'), N.click('button:has-text("Confirm with Telegram")')]); await bot.close(); await t.see(nia, 'This page updates by itself');
verified = true; await N.waitForSelector('.v-row.ok[data-v=phone]', { timeout: 8000 });
await t.stop(); t.done('E2E invite');
