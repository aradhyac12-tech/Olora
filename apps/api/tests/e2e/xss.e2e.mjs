// Browser e2e: hostile text in every field another person controls is shown as text and never runs or becomes markup, on every screen that displays it.
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const NAME = `<img src=x onerror="window.__pwn=1">"'><svg/onload=window.__pwn=1>`;
const HEAD = `"><script>window.__pwn=1</script><a href="javascript:window.__pwn=1">x</a>`;
const LOC = `' onfocus='window.__pwn=1' autofocus='`;
const NOTE = `</div><iframe srcdoc="<script>parent.__pwn=1</script>"></iframe><style>*{display:none}</style>`;
const evil = await t.person('xssevil'), ana = await t.person('xssana');
await t.register(evil, NAME, 'evil.one'); await t.register(ana, 'Ana Viewer', 'ana.view');
await t.listable(evil); // listing by name is opt-in
await t.tab(evil, 'Profile'); await evil.page.click('button[data-do=go][data-to=editProfile]');
await evil.page.fill('#ph', HEAD); await evil.page.fill('#pl', LOC); await evil.page.fill('#pd', NOTE); await evil.page.click('#profForm button[type=submit]'); await t.see(evil, 'Profile saved');
const clean = async (p, where) => {
  await p.page.waitForTimeout(300);
  assert.equal(await p.page.evaluate(() => window.__pwn), undefined, `${where}: nothing ran`);
  const injected = await p.page.evaluate(() => document.querySelectorAll('#app img[src="x"], #app svg[onload], #app script, #app iframe, #app [onerror], #app [onfocus], #app [onload], #app a[href^="javascript"]').length);
  assert.equal(injected, 0, `${where}: no injected elements`);
  assert.ok(!(await p.page.evaluate(() => document.querySelector('#app')?.getAttribute('style') || '')).includes('display'), `${where}: no injected style`);
};
// a stranger sees the name in the directory, in search, and on the locked card
await t.tab(ana, 'Discover'); await ana.page.waitForSelector('[aria-label="Everyone on Olora"] .result'); await clean(ana, 'directory');
const evilRow = ana.page.locator('[aria-label="Everyone on Olora"] .result:has-text("@evil.one")'), more = ana.page.locator('button[data-do=dirMore]'); // the list is A to Z, a page at a time: read on until she appears
for (let i = 0; i < 20 && !(await evilRow.count()) && await more.count(); i++) { const n = await ana.page.locator('[aria-label="Everyone on Olora"] .result').count(); await more.click(); await ana.page.waitForFunction((x) => document.querySelectorAll('[aria-label="Everyone on Olora"] .result').length > x, n); }
assert.ok((await ana.page.locator('[aria-label="Everyone on Olora"] .result:has-text("@evil.one")').innerText()).includes('<img src=x'), 'the hostile name is displayed literally, as text');
await ana.page.click('[aria-label="Everyone on Olora"] .result:has-text("@evil.one") button[data-do=openProfile]'); await t.see(ana, 'This profile is locked'); await clean(ana, 'locked card');
// after connecting, headline, place and note are shown: as text
await ana.page.waitForSelector('button[data-do=directOpen]'); await ana.page.click('button[data-do=directOpen]'); await ana.page.fill('#nt', NOTE);
await ana.page.click('#requestForm button[type=submit]'); await ana.page.waitForTimeout(800); await clean(ana, 'after requesting');
await evil.page.reload(); await t.tab(evil, 'Connections'); await clean(evil, 'connections (request note)');
await evil.page.click('button[data-do=confirm]'); await evil.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]'));
await ana.page.reload(); await t.tab(ana, 'Connections'); await ana.page.waitForTimeout(500); await clean(ana, 'connections (connected)');
await t.lookup(ana, 'evil.one'); await ana.page.waitForSelector('.profile-card'); await clean(ana, 'unlocked card');
const card = await ana.page.locator('.profile-card').innerText(); assert.ok(card.includes('window.__pwn=1'), 'the hostile headline and note are displayed as plain text');
await t.tab(ana, 'Home'); await ana.page.waitForTimeout(500); await clean(ana, 'home');
await t.stop(); t.done('E2E xss');
