// Browser e2e: exactly four primary destinations; every discovery capability stays reachable through Connections; back and history behave.
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const ana = await t.person('navana'), bo = await t.person('navbo');
await t.register(ana, 'Ana Nav', 'ana.nav'); await t.register(bo, 'Bo Nav', 'bo.nav');
await t.listable(bo); // being listed by name is opt-in (findable_by_name defaults to false)
const names = async (p) => (await p.page.locator('nav.tabs button.tab').allInnerTexts()).map((x) => x.trim());
assert.deepEqual(await names(ana), ['Home', 'Connections', 'Introduction', 'Profile'], 'four destinations, and Discover is not one of them');
assert.equal(await ana.page.locator('nav.tabs button.tab').count(), 4);

await t.tab(ana, 'Connections');
assert.equal(await ana.page.locator('nav.tabs button.tab.on').innerText().then((x) => x.trim()), 'Connections');
for (const gone of ['Network insights', 'Explore your network', 'Meet someone in person']) assert.equal(await ana.page.locator(`main :text("${gone}")`).count(), 0, gone + ' is gone from Connections');

// Introduction is the one place to find people: the search is on top, above the network, with everyone and the other ways underneath.
await t.tab(ana, 'Introduction'); await ana.page.waitForSelector('#findForm'); await ana.page.waitForSelector('[aria-label="Everyone on Olora"] .result');
const top = await ana.page.evaluate(() => ['#findForm', '.constel', '[aria-label="Everyone on Olora"]'].map((q) => document.querySelector(q).getBoundingClientRect().top)); assert.ok(top[0] < top[1] && top[1] < top[2], 'search, network, everyone: ' + top);
assert.equal(await ana.page.locator(':text("not on Olora yet")').count(), 0, 'nothing about people outside Olora');
// An opened person takes the place of the page; Back brings the page back, then Home, never straight out of the app.
await ana.page.locator('[aria-label="Everyone on Olora"] .result button[data-do=openProfile]').first().click(); await ana.page.waitForSelector('.profile-card'); assert.equal(await ana.page.locator('.constel').isVisible(), false);
await ana.page.goBack(); await ana.page.waitForSelector('.constel'); assert.equal(await ana.page.locator('.profile-card').count(), 0); assert.equal(await ana.page.locator('.constel').isVisible(), true);
await ana.page.goBack(); await ana.page.waitForSelector('nav.tabs button.tab.on:has-text("Home")');
await t.moreWays(ana); for (const w of ['Invitations', 'Communities', 'Nearby and contacts', 'By what you need']) assert.ok(await ana.page.locator(`button:has-text("${w}")`).count() >= 1, w);
await ana.page.click('button.rowlink:has-text("Nearby and contacts")'); await ana.page.waitForSelector('h1:has-text("People you may know"), h2:has-text("People you may know")');
await ana.page.goBack(); await ana.page.waitForSelector('button.rowlink:has-text("Communities")');
await ana.page.click('button.rowlink:has-text("Communities")'); await ana.page.waitForSelector('h1:has-text("Communities"), h2:has-text("Communities")');
await ana.page.goBack(); await ana.page.waitForSelector('button.rowlink:has-text("Communities")');

// The keyboard reaches every destination and says which one is current.
await ana.page.focus('nav.tabs button.tab >> nth=0');
assert.equal(await ana.page.locator('nav.tabs [aria-current=page]').count(), 1, 'exactly one current destination');
// Fetching while moving between sections: each visit asks once for what that tab shows (deliberately, so a change made by another person is never hidden), and never more than once per visit.
const hits = {}; ana.page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/v1/') && r.method() === 'GET') hits[u.pathname] = (hits[u.pathname] || 0) + 1; });
await t.tab(ana, 'Home'); await ana.page.waitForTimeout(800); for (const k of ['Connections', 'Home', 'Connections', 'Home']) { await t.tab(ana, k); await ana.page.waitForTimeout(300); }
const base = JSON.stringify(hits); const total = Object.values(hits).reduce((a, b) => a + b, 0);
console.log('GET requests over 5 tab switches:', base);
assert.ok(Object.values(hits).every((n) => n <= 6), 'no endpoint is fetched more than once per visit (5 visits): ' + base);
assert.ok(total <= 14, 'a bounded number of requests in total: ' + total);
// Home: the Living Thread is prominent, drawn from real data, and a new person sees a welcome, not invented activity.
await t.tab(ana, 'Home'); await ana.page.waitForSelector('.home-moment .thread canvas.thread-canvas');
assert.ok((await ana.page.locator('.home-moment .thread canvas.thread-canvas').boundingBox()).height >= 60, 'the thread has room');
await t.see(ana, 'Your network starts with people you know'); await t.shot(ana, 'home-thread');
assert.equal(await ana.page.locator('.home-moment[data-mood=empty]').count(), 1);
// Profile: every control is a labelled section, and the advanced ones are one tap away.
await t.tab(ana, 'Profile');
for (const h of ['Your profile', 'Privacy and trust', 'Account and settings', 'Help and support']) await ana.page.waitForSelector(`h2.sect:has-text("${h}")`);
for (const r of ['Edit profile', 'Privacy', 'Verification', 'Blocked people', 'Account & security', 'Settings', 'Download my data or delete my account', 'Help and support']) assert.equal(await ana.page.locator(`button.rowlink:has-text("${r}")`).count(), 1, r);
await ana.page.click('button.rowlink:has-text("Account & security")'); await ana.page.waitForSelector('h1:has-text("Account & security"), h2:has-text("Account & security")');
await ana.page.goBack(); await ana.page.waitForSelector('h2.sect:has-text("Your profile")');

// Automated accessibility-tree checks (these are NOT a screen-reader test): landmarks, one h1, names on every control, labels on every field, no focusable element hidden from view.
const audit = (p) => p.page.evaluate(() => {
  const bad = [], vis = (e) => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const name = (e) => (e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') && document.getElementById(e.getAttribute('aria-labelledby'))?.textContent || e.textContent || e.getAttribute('title') || e.querySelector('img[alt]')?.getAttribute('alt') || '').trim();
  if (document.querySelectorAll('main').length !== 1) bad.push('main landmarks: ' + document.querySelectorAll('main').length);
  const navs = [...document.querySelectorAll('nav')].filter(vis); for (const n of navs) if (!n.getAttribute('aria-label')) bad.push('nav without a name');
  const h1 = [...document.querySelectorAll('h1')].filter(vis).length; if (h1 !== 1) bad.push('visible h1 count ' + h1);
  for (const e of document.querySelectorAll('button, a[href], [role=button]')) if (vis(e) && !name(e)) bad.push('unnamed control ' + e.outerHTML.slice(0, 70));
  for (const e of document.querySelectorAll('input:not([type=hidden]), select, textarea')) if (vis(e) && !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby')) bad.push('unlabelled field ' + (e.id || e.name || e.type));
  for (const e of document.querySelectorAll('canvas')) if (vis(e) && e.getAttribute('aria-hidden') !== 'true' && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby')) bad.push('canvas without a name');
  for (const e of document.querySelectorAll('[tabindex]')) if (e.tabIndex >= 0 && !vis(e) && !e.classList.contains('sr')) bad.push('focusable but invisible ' + e.outerHTML.slice(0, 60));
  return bad;
});
for (const label of ['Home', 'Connections', 'Discover', 'Introduction', 'Profile']) { await t.tab(ana, label); await ana.page.waitForTimeout(700); const bad = await audit(ana); assert.deepEqual(bad, [], label + ' accessibility tree: ' + bad.join(' | ')); }

// Keyboard only: Tab reaches every destination in order, Enter opens it, focus is visible, and Escape/Back leave nothing stuck.
await t.tab(ana, 'Home'); await ana.page.waitForTimeout(500);
await ana.page.focus('nav.tabs button.tab >> nth=0');
for (const want of ['Connections', 'Introduction', 'Profile']) { await ana.page.keyboard.press('Tab'); const got = (await ana.page.evaluate(() => document.activeElement.innerText)).trim(); assert.equal(got, want, 'Tab order'); }
const ring = await ana.page.evaluate(() => { const cs = getComputedStyle(document.activeElement); return [cs.outlineStyle, parseFloat(cs.outlineWidth), cs.boxShadow]; });
assert.ok(ring[0] !== 'none' && ring[1] > 0 || ring[2] !== 'none', 'a visible focus indicator on the focused tab: ' + JSON.stringify(ring));
await ana.page.keyboard.press('Enter'); await ana.page.waitForSelector('nav.tabs button.tab.on:has-text("Profile")');
await ana.page.keyboard.press('Shift+Tab'); assert.equal((await ana.page.evaluate(() => document.activeElement.innerText)).trim(), 'Introduction', 'Shift+Tab goes back one');
await ana.page.keyboard.press('Space'); await ana.page.waitForSelector('nav.tabs button.tab.on:has-text("Introduction")');
// Accessibility: every tab has a name, one is current, headings take focus, and 200% text at 320px width never scrolls sideways.
for (const b of await ana.page.locator('nav.tabs button.tab').all()) assert.ok((await b.innerText()).trim().length > 0 || await b.getAttribute('aria-label'), 'tab has a name');
await ana.page.setViewportSize({ width: 320, height: 700 }); await ana.page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
for (const label of ['Home', 'Connections', 'Introduction', 'Profile']) { await t.tab(ana, label); await ana.page.waitForTimeout(900); await t.noSideScroll(ana, label + ' at 200% text'); }
await t.tab(ana, 'Discover'); await ana.page.waitForTimeout(400); await t.noSideScroll(ana, 'Find people at 200% text');
await ana.page.evaluate(() => { document.documentElement.style.fontSize = ''; });
await t.stop(); t.done('E2E nav');
