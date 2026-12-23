// Browser e2e: the Introductions "find a person" bar. A brand-new member is findable with no setup; typing finds them live without losing focus; clear works; the rows are honest; nothing is invented.
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const ana = await t.person('fbana'), bea = await t.person('fbbea');
await t.register(ana, 'Ana Finder', 'ana.finder'); await t.register(bea, 'Bea Searchable', 'bea.searchable'); // Bea changes no setting after signing up
await t.tab(ana, 'Introduction'); await ana.page.waitForSelector('#findForm.pro');
assert.equal(await ana.page.locator('.fchips .chip').count(), 2, 'two ways to search: by name or by university'); assert.equal(await ana.page.locator('.fclear').count(), 0, 'no clear button on an empty field');
// typing finds her live, and the field keeps focus
await ana.page.click('#un'); await ana.page.keyboard.type('Bea Search', { delay: 40 });
await ana.page.waitForSelector('.frow'); assert.equal(await ana.page.locator('.frow').count(), 1);
assert.match(await ana.page.locator('.frow').first().innerText(), /Bea Searchable[\s\S]*@bea\.searchable/);
assert.equal(await ana.page.evaluate(() => document.activeElement && document.activeElement.id), 'un', 'typing is never interrupted');
assert.equal(await ana.page.locator('.fclear').count(), 1, 'clear appears once there is text');
assert.ok(await ana.page.locator('.frow .pill').count() === 1, 'one honest status per row (no route yet, as they share nobody)');
// two letters is too short: nothing is searched, nothing is shown
await ana.page.fill('#un', 'Be'); await ana.page.waitForTimeout(700); assert.equal(await ana.page.locator('.frow').count(), 0);
// a name nobody has: a clear message
await ana.page.fill('#un', 'Zzzqqq Nobody'); await ana.page.waitForSelector(':text("No one found")');
// clear empties the field and results
await ana.page.fill('#un', 'bea.search'); await ana.page.waitForSelector('.frow'); await ana.page.click('.fclear');
assert.equal(await ana.page.inputValue('#un'), ''); assert.equal(await ana.page.locator('.frow').count(), 0); assert.equal(await ana.page.locator('.fclear').count(), 0);
// by hand: Enter opens the profile card of an exact @username, still locked
await ana.page.fill('#un', '@bea.searchable'); await ana.page.keyboard.press('Enter'); await ana.page.waitForSelector('.profile-card');
await t.see(ana, 'Bea Searchable');
// a screen that fails to draw says so, instead of a button that seems dead
await t.tab(ana, 'Profile'); await ana.page.evaluate(() => { window.Olora.views.trust = () => { throw new Error('forced for the test'); }; });
await ana.page.click('button.rowlink:has-text("Verification")'); await ana.page.waitForSelector('[role=alert]:has-text("could not open")');
await ana.page.click('button:has-text("Go to Home")'); await ana.page.waitForSelector('.home-moment');
// a person is open, then the field is emptied by hand: the network and everyone come back, and the field keeps the focus
await t.tab(ana, 'Introduction'); await ana.page.click('#un'); await ana.page.keyboard.type('Bea Search', { delay: 40 }); await ana.page.click('.frow'); await ana.page.waitForSelector('.profile-card'); assert.equal(await ana.page.locator('[aria-label="Everyone on Olora"]').count(), 0);
await ana.page.fill('#un', ''); await ana.page.waitForSelector('[aria-label="Everyone on Olora"] .result'); assert.equal(await ana.page.locator('.constel').isVisible(), true); assert.equal(await ana.page.evaluate(() => document.activeElement.id), 'un'); assert.equal(await ana.page.locator('.profile-card').count(), 0);
await t.stop(); t.done('E2E findbar');
