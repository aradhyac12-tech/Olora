// Browser e2e: the terms screen, the closed sign-up form, notification badges and the updates list, through the real UI, app and PostgreSQL.
// Usage: node notices.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';
const [, , , base] = process.argv;

await t.start();
// ---- sign-up closed: only existing accounts get a password form
const visitor = await t.person('visitor');
await visitor.page.route('**/v1/auth/options', async (route) => { const res = await route.fetch(); await route.fulfill({ response: res, json: { ...(await res.json()), passwordSignup: false } }); });
await visitor.page.route('**/config.js', async (route) => {
  const res = await route.fetch(); const body = (await res.text()).replace('"passwordSignup":true', '"passwordSignup":false');
  await route.fulfill({ response: res, body });
});
await visitor.page.goto(base); await visitor.page.waitForSelector('#authForm');
assert.equal(await visitor.page.locator('#swap').count(), 0, 'no create-account switch'); assert.equal(await visitor.page.locator('#dn').count(), 0);
await t.see(visitor, 'New accounts are not open on this server yet.'); await t.shot(visitor, '1-signup-closed');

// ---- terms and age screen
const ria = await t.person('ria');
await ria.page.goto(base); await t.createAccount(ria, 'Ria Sen'); await ria.page.waitForSelector('#consentGo[disabled]');
assert.equal(await ria.page.locator('.tabs').count(), 0, 'nothing of the app before agreeing');
await t.shot(ria, '2-terms'); await t.noSideScroll(ria, 'terms');
await ria.page.setViewportSize({ width: 320, height: 700 }); await t.noSideScroll(ria, 'terms at 320'); await ria.page.setViewportSize(t.PHONE);
// data and deletion stay reachable, and Back returns
await t.click(ria, 'Download my data or delete my account'); await ria.page.waitForSelector('#delForm'); await ria.page.click('button.back'); await ria.page.waitForSelector('#consentForm');
// the server starts asking for the terms while the app is open (an update going out): the terms screen appears, not "no access"
let missing = 1;
await ria.page.route('**/v1/policy', (route) => missing-- > 0 ? route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"NOT_FOUND"}}' }) : route.continue());
await ria.page.reload(); await ria.page.waitForSelector('#consentForm');
assert.doesNotMatch(await ria.page.locator('#app').innerText(), /do not have access/); await ria.page.unroute('**/v1/policy');
// a failed attempt keeps the ticks and can be retried
await ria.page.route('**/v1/policy', (route) => route.request().method() === 'POST' ? route.abort() : route.continue());
await ria.page.check('#c18'); await ria.page.check('#cterms'); await ria.page.click('#consentGo'); await t.see(ria, 'Cannot reach the server.');
assert.ok(await ria.page.isChecked('#c18') && await ria.page.isChecked('#cterms'));
await ria.page.unroute('**/v1/policy'); await ria.page.click('#consentGo'); await ria.page.waitForSelector('#gateForm');
await t.chooseUsername(ria, 'ria.sen');
// agreeing once is enough, and a later launch does not stop on it
await ria.page.reload(); await ria.page.waitForSelector('.tabs'); assert.equal(await ria.page.locator('#consentForm').count(), 0);

async function join(name, display, uname) {
  const p = await t.person(name, name === 'tara' ? t.DESKTOP : t.PHONE); await t.register(p, display, uname); await t.confirmEmail(p);
  await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")'); await t.toggle(p, 'discoverable', true); await t.toggle(p, 'acceptsIntroductions', true);
  return p;
}
await t.confirmEmail(ria);
const colin = await join('colin', 'Colin Roy', 'colin.roy'), tara = await join('tara', 'Tara Iyer', 'tara.iyer');
const badge = (p, label) => p.page.locator(`button.tab:has-text("${label}") .badge`);

// ---- a connection request shows a count on the other side
await t.requestConnection(ria, colin);
await colin.page.reload(); await colin.page.waitForSelector('button.tab:has-text("Connections") .badge');
assert.match((await badge(colin, 'Connections').textContent()).trim(), /^1/);
await t.tab(colin, 'Connections'); await colin.page.click('button[data-do=confirm]'); await badge(colin, 'Connections').waitFor({ state: 'detached' });
await t.requestConnection(tara, colin);
await colin.page.reload(); await t.tab(colin, 'Connections'); await colin.page.click('button[data-do=confirm]'); await colin.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]'));

// ---- ask for an introduction; the connector is told
await t.lookup(ria, 'tara.iyer'); await t.click(ria, 'Yes, this is them'); await t.click(ria, 'Request introduction'); await ria.page.click('button[data-do=ask]'); await ria.page.waitForSelector('#composeForm');
await ria.page.locator('#composeForm textarea').fill('Could you introduce us?'); await ria.page.click('#composeForm button[type=submit]'); await ria.page.waitForSelector('#composeForm', { state: 'detached' });
await colin.page.reload(); await colin.page.waitForSelector('button.tab:has-text("Introduction") .badge'); await t.shot(colin, '3-badge');
await t.tab(colin, 'Introduction'); await t.see(colin, 'Someone you know asked you for an introduction.'); await t.see(colin, 'New ·'); await t.shot(colin, '4-updates'); await t.noSideScroll(colin, 'updates');
assert.match((await badge(colin, 'Introduction').textContent()).trim(), /^1/, 'still waiting for an answer after being read');
await colin.page.click('button[data-act=connector_accept]'); await badge(colin, 'Introduction').waitFor({ state: 'detached' });

// ---- the target is told, opens it from the update, and answers; the requester sees the result without a reload
await tara.page.reload(); await tara.page.waitForSelector('button.tab:has-text("Introduction") .badge');
await t.tab(tara, 'Introduction'); await tara.page.click('button.update'); await tara.page.waitForSelector('[data-intro]:focus'); await t.shot(tara, '5-desktop'); await t.noSideScroll(tara, 'desktop updates');
await t.lookup(ria, 'colin.roy'); await ria.page.waitForSelector('.profile-card'); // on the same page, but with a person open: the updates are out of sight
await tara.page.click('button[data-act=target_accept]'); await badge(tara, 'Introduction').waitFor({ state: 'detached' });
await ria.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // what coming back to the app does
await ria.page.waitForSelector('button.tab:has-text("Introduction") .badge.dot'); await ria.page.waitForTimeout(1000); assert.equal(await ria.page.locator('button.tab:has-text("Introduction") .badge.dot').count(), 1, 'not read while it could not be seen');
await t.tab(ria, 'Introduction'); await t.see(ria, 'An introduction was accepted.');
await ria.page.waitForSelector('button.tab:has-text("Introduction") .badge', { state: 'detached' });
await ria.page.reload(); await t.tab(ria, 'Introduction'); await t.see(ria, 'An introduction was accepted.'); assert.equal(await ria.page.locator('.update.new').count(), 0, 'read stays read');

// ---- signing out clears it
await t.tab(ria, 'Profile'); await ria.page.click('button.signout'); await ria.page.waitForSelector('#authForm'); assert.equal(await ria.page.locator('.badge, .updates').count(), 0);
await t.stop(); t.done('E2E notices');
