// Browser e2e: Back, the confirmation sheet, and measured contrast and tap sizes in light and dark, through the real UI, app and PostgreSQL.
// Usage: node polish.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';
import { audit } from './audit.mjs';
const [, , , base] = process.argv;
const found = new Map(); // problem -> where it was first seen
let screens = 0;
/** Measures the screen at two phone widths and on a desktop, in light and dark. */
async function check(p, where) {
  screens++;
  for (const scheme of ['light', 'dark']) {
    await p.page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    for (const size of [t.PHONE, { width: 320, height: 700 }, t.DESKTOP]) {
      await p.page.setViewportSize(size); await p.page.waitForTimeout(160); // let colour transitions finish
      for (const problem of await p.page.evaluate(audit, size.width < 720)) if (!found.has(problem)) found.set(problem, `${where} ${scheme} ${size.width}`);
      await t.noSideScroll(p, `${where} ${size.width}`);
    }
    await p.page.setViewportSize(t.PHONE); await t.shot(p, `${where}-${scheme}`);
  }
  await p.page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
const heading = (p) => p.page.locator('#app h1').first().innerText();
const at = async (p, title) => { await p.page.waitForFunction((x) => document.querySelector('#app h1')?.textContent.includes(x), title); };
const back = (p) => p.page.evaluate(() => history.back());
const profileRow = async (p, label) => { await t.tab(p, 'Profile'); await p.page.click(`button.rowlink:has-text("${label}")`); };

await t.start();
const una = await t.person('polishuna'), vik = await t.person('polishvik');
await una.page.goto(base); await una.page.waitForSelector('#authForm'); await check(una, 'sign-in');
await una.page.click('#swap'); await check(una, 'create-account'); await una.page.click('#swap');
await una.page.click('button[data-do=forgot]'); await check(una, 'forgot'); await una.page.click('button[data-do=authBack]');
await t.createAccount(una, 'Una Pillai'); await check(una, 'terms'); await t.agree(una);
await una.page.waitForSelector('#gateForm'); await check(una, 'username'); await una.page.fill('#gu', 'polish.una'); await una.page.click('#unGo:not([disabled])');
await una.page.waitForSelector('#aboutForm'); await check(una, 'about'); await t.finishSetup(una); una.username = 'polish.una';
await t.register(vik, 'Vik Shah', 'polish.vik');
for (const p of [una, vik]) { await t.confirmEmail(p); await profileRow(p, 'Privacy'); await t.toggle(p, 'discoverable', true); await t.toggle(p, 'acceptsIntroductions', true); }
await t.lookup(una, 'polish.vik'); await una.page.waitForSelector('.profile-card'); await check(una, 'found-person');
await t.click(una, 'Yes, this is them'); await t.openDirect(una); await check(una, 'request-form');
await una.page.selectOption('#rt', 'colleague'); await una.page.click('#requestForm button[type=submit]'); await t.see(una, 'pending request');
await vik.page.reload(); await t.tab(vik, 'Connections'); await vik.page.waitForSelector('button[data-do=confirm]'); await check(vik, 'connection-waiting'); await vik.page.click('button[data-do=confirm]'); await t.see(vik, 'Connected');

// ---- measured screens
for (const label of ['Home', 'Discover', 'Connections', 'Introduction', 'Profile']) { await t.tab(una, label); await una.page.waitForTimeout(500); await check(una, `tab-${label}`); }
const rows = await una.page.locator('button.rowlink').allInnerTexts();
assert.ok(rows.length >= 5, rows.join());
for (const [i, label] of rows.slice(0, -1).entries()) { // the last row is Sign out
  await t.tab(una, 'Profile'); await una.page.locator('button.rowlink').nth(i).click();
  if (/^(Rate Olora|Report a bug)$/.test(label.trim())) { await una.page.waitForSelector('dialog.fb[open]'); await una.page.waitForTimeout(400); await check(una, `sheet-${label}`); await una.page.click('[data-fb=close]'); await una.page.waitForSelector('dialog.fb', { state: 'detached' }); continue; } // a small sheet, not a page
  await una.page.waitForSelector('button.back'); await una.page.waitForTimeout(500);
  await check(una, `profile-${label.split('\n')[0].replace(/\W+/g, '-')}`);
}
await t.trust(una); for (const s of ['Verification', 'Identity', 'Help']) { await t.chip(una, s); await una.page.waitForTimeout(500); await check(una, `trust-${s}`); }

// ---- the confirmation sheet
await t.tab(una, 'Connections'); await una.page.click('button[data-do=connMore]'); await check(una, 'connection-open');
const card = una.page.locator('article.person'), sheet = una.page.locator('dialog.sheet');
await una.page.click('button[data-do=blockConn]'); await sheet.waitFor();
assert.equal(await una.page.evaluate(() => document.activeElement.getAttribute('data-sheet')), 'no', 'Cancel is selected first');
assert.equal(await sheet.locator('[data-sheet=yes]').innerText(), 'Block');
await check(una, 'sheet');
let posts = 0; una.page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/v1/')) posts++; });
await sheet.locator('[data-sheet=no]').click(); await sheet.waitFor({ state: 'detached' });
assert.equal(await una.page.evaluate(() => document.activeElement.getAttribute('data-do')), 'blockConn', 'focus returns to the button');
await una.page.click('button[data-do=blockConn]'); await una.page.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
await una.page.click('button[data-do=blockConn]'); await una.page.mouse.click(10, 10); await sheet.waitFor({ state: 'detached' });
await una.page.click('button[data-do=blockConn]'); await sheet.locator('p').click(); assert.equal(await sheet.count(), 1, 'a tap on the question changes nothing');
await back(una); await sheet.waitFor({ state: 'detached' }); await at(una, 'Connections');
assert.equal(posts, 0, 'nothing was sent by closing the question'); assert.equal(await card.count(), 1);

// ---- Back in the browser
await profileRow(una, 'Settings'); await at(una, 'Settings');
await back(una); await una.page.waitForSelector('button.rowlink:has-text("Settings")');
await back(una); await una.page.waitForSelector('.home-moment');
await profileRow(una, 'Settings'); await una.page.click('button.back'); await una.page.waitForSelector('button.rowlink:has-text("Settings")'); // the in-app button keeps history in step
await back(una); await una.page.waitForSelector('.home-moment');
await t.trust(una); await una.page.waitForSelector('.v-list'); await back(una); await una.page.waitForSelector('button.rowlink:has-text("Settings")'); await t.tab(una, 'Connections'); await t.tab(una, 'Introduction'); await back(una); await una.page.waitForSelector('.home-moment');
await profileRow(una, 'Settings'); await una.page.reload(); await una.page.waitForSelector('.home-moment'); await una.page.waitForTimeout(300);
await profileRow(una, 'Settings'); await back(una); await una.page.waitForSelector('button.rowlink:has-text("Settings")'); await back(una); await una.page.waitForSelector('.home-moment');
// from a fresh visit, Back on the first screen leaves Olora at the first press
const fresh = await una.ctx.newPage(); await fresh.goto(base); await fresh.waitForSelector('.home-moment'); await fresh.click('button.tab:has-text("Profile")'); await fresh.goBack(); await fresh.waitForSelector('.home-moment');
await fresh.goBack(); assert.equal(fresh.url(), 'about:blank'); await fresh.close();

// ---- Android's Back button
const app = await t.person('polishapp', t.PHONE, { serviceWorkers: 'block' });
await app.page.addInitScript(() => {
  window.__left = 0; const on = {};
  window.__press = () => on.backButton();
  window.Capacitor = { isNativePlatform: () => true, Plugins: { App: { addListener: (n, f) => { on[n] = f; }, getLaunchUrl: () => Promise.resolve(null), minimizeApp: () => { window.__left++; } } } };
});
await app.page.goto(base); await app.page.fill('#em', una.email); await app.page.fill('#pw', t.PASSWORD); await app.page.click('#authForm button[type=submit]'); await app.page.waitForSelector('.tabs, [data-step=access]'); await t.passAccess(app); await app.page.waitForSelector('.tabs');
const press = () => app.page.evaluate(() => window.__press()), left = () => app.page.evaluate(() => window.__left);
await profileRow(app, 'Settings'); await press(); await app.page.waitForSelector('button.rowlink:has-text("Settings")'); await press(); await app.page.waitForSelector('.home-moment'); assert.equal(await left(), 0);
await press(); assert.equal(await left(), 1, 'Back on the first screen puts the app away');
await t.tab(app, 'Connections'); await app.page.click('button[data-do=connMore]'); await app.page.click('button[data-do=revoke]'); await press(); await app.page.locator('dialog.sheet').waitFor({ state: 'detached' }); await at(app, 'Connections');
assert.equal(await app.page.evaluate(() => history.state), null, 'the app does not use browser history');

// ---- deleting an account asks first
await profileRow(vik, 'Download my data or delete'); await vik.page.fill('#dc', 'delete my account'); await vik.page.fill('#dp', t.PASSWORD); await vik.page.click('#delForm button[type=submit]');
await vik.page.locator('dialog.sheet [data-sheet=no]').click(); await vik.page.waitForSelector('#delForm');
await vik.page.click('#delForm button[type=submit]'); await t.yes(vik); await vik.page.waitForSelector('#authForm'); await t.see(vik, 'Account deleted');

console.log(`${screens} screens measured, each in light and dark at 320, 390 and 1280 px`);
assert.deepEqual([...found].map(([k, v]) => `${k}  [${v}]`), [], 'contrast and tap size');
await t.stop(); t.done('E2E polish');
