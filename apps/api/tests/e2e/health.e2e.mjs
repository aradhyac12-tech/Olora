// Browser e2e: something fails on a phone, and the administrator sees it without anybody writing anything.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';
import { audit } from './audit.mjs';
await t.start(); const a = await t.person('healthann'), b = await t.person('healthbob'), A = a.page, B = b.page;
await t.register(a, 'Ann Healthy', 'ann.healthy'); await t.register(b, 'Bob Broken', 'bob.broken'); execFileSync('node', ['scripts/grant-role.mjs', 'grant', a.email, 'admin'], { stdio: 'pipe', env: process.env }); await A.reload(); await A.waitForSelector('.tabs');
const forget = (re) => { for (let i = t.errors.length - 1; i >= 0; i--) if (re.test(String(t.errors[i]))) t.errors.splice(i, 1); };
// a mistake in the code while Bob uses the app, with something private in its text
await t.tab(b, 'Connections'); const sent = B.waitForResponse((r) => r.url().endsWith('/v1/app/problems') && r.status() === 201, { timeout: 20000 });
await B.evaluate(() => { setTimeout(function brokenCard() { throw new TypeError('Cannot read properties of undefined (reading \'journeyTest\') for bob@example.test "see you at the lake"'); }, 0); }); const body = (await sent).request().postData(); assert.ok(!/bob@|lake/.test(body), body); assert.ok(body.includes('journeyTest')); assert.equal(await B.evaluate(() => window.OloraHealth.waiting()), 0); forget(/journeyTest/);
assert.ok(await B.locator('nav.tabs').count(), 'the app goes on');
// an application file that breaks before the app exists: reported without the app, by someone not signed in
const c = await t.person('healthnew'), C = c.page; await C.route('**/app.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'throw new Error("journeyStart failed");' })); const early = C.waitForResponse((r) => r.url().endsWith('/v1/app/problems') && r.status() === 201, { timeout: 20000 }); const going = C.goto(t.base + '/').catch(() => {}); /* the test's own goto waits for a ready app, and this one never is */ await early; await going; forget(/journeyStart/);
// the administrator
await A.evaluate(() => window.Olora.openPlace('problems')); await t.see(a, 'journeyTest'); await t.see(a, 'Olora could not start'); assert.equal(await A.locator('.problem').count(), 2, 'one failure, one entry'); await t.see(a, 'Server now'); const card = A.locator('.problem', { hasText: 'journeyTest' }); await card.locator('[data-do=problemMore]').click(); await A.waitForSelector('.problem pre:has-text("brokenCard")'); await t.see(a, 'Steps:'); assert.deepEqual(await A.evaluate(audit, true), [], 'problems'); await t.shot(a, 'problems');
await A.evaluate(() => { navigator.clipboard.writeText = (x) => { window.__copied = x; return Promise.resolve(); }; }); await card.locator('[data-do=problemCopy]').click(); await t.see(a, 'Paste it to Claude'); assert.match(await A.evaluate(() => window.__copied), /^Olora problem: TypeError[\s\S]*brokenCard/);
await card.locator('[data-do=problemFixed]').click(); await card.waitFor({ state: 'detached' });
await A.evaluate(() => window.Olora.go('staff', 'home')); await A.waitForSelector('[data-do=staffSection][data-k=problems]');
// the switch
await B.evaluate(() => window.Olora.go('settings')); await B.waitForSelector('input[data-do=problemReports]:checked'); assert.deepEqual(await B.evaluate(audit, true), [], 'settings'); await B.click('label.switch:has(input[data-do=problemReports])'); await t.see(b, 'Problem reports off'); await B.evaluate(() => window.OloraHealth.add('error', 'Off', 'nothing')); assert.equal(await B.evaluate(() => window.OloraHealth.waiting()), 0); await t.shot(b, 'reports-off');
assert.deepEqual(t.errors, []); console.log('health e2e: PASSED'); await t.stop(); process.exit(0);
