// Browser e2e: OLOra Tap over the QR path (the path every device has). Two real accounts against the real API. NFC is native and is NOT exercised here (docs/OLORA_TAP.md).
// Usage: node tap.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';
import { audit } from './audit.mjs';

await t.start();
const ana = await t.person('tapana'); await t.register(ana, 'Ana Tap', 'ana.tap');
const bek = await t.person('tapbek'); await t.register(bek, 'Bek Tap', 'bek.tap');
const open = async (p) => { await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Settings")'); await p.page.click('button[data-do=tapOpen]'); await p.page.waitForSelector('button[data-do=tapStart]'); };
const code = (p) => p.page.evaluate(() => window.Olora.tap.state.token);

// ---- Home has an entry; there is no fifth tab
assert.equal(await ana.page.locator('nav button, .tabs button').count() <= 5, true);
await open(ana); await t.see(ana, 'Ready to share');
await t.shot(ana, 'tap-idle'); assert.deepEqual(await ana.page.evaluate(audit, true), [], 'tap idle');

// ---- start: a QR appears, expires in two minutes, holds no profile data
await ana.page.click('button[data-do=tapStart]'); await ana.page.waitForSelector('svg.tap-qr');
const token = await code(ana); assert.match(token, /^[A-Za-z0-9_-]{32}$/);
assert.equal(await ana.page.locator('svg.tap-qr').getAttribute('role'), 'img');
const qrText = await ana.page.evaluate(() => window.Olora.tap.linkFor(window.Olora.tap.state.token)); assert.ok(qrText.endsWith('#/tap/' + token)); assert.ok(!/ana|@|email/i.test(qrText.replace(/^https?:\/\/[^/]+/, '').replace(/^.*#\/tap\//, '')));
await t.shot(ana, 'tap-code'); assert.deepEqual(await ana.page.evaluate(audit, true), [], 'tap code');

// ---- the other person pastes the link (the camera path needs a real camera; the link path is the same redeem call)
await open(bek); await bek.page.click('button[data-do=tapManual]'); await bek.page.fill('#tapPaste', qrText); await bek.page.click('#tapPasteForm button[type=submit]');
await t.see(bek, 'Ana Tap'); await bek.page.waitForSelector('button[data-do=tapConfirm]');
await t.see(ana, 'Bek Tap'); await ana.page.waitForSelector('button[data-do=tapConfirm]', { timeout: 8000 });
assert.equal(await ana.page.locator('svg.tap-qr').count(), 0, 'the code is gone once used');
await t.shot(bek, 'tap-card'); assert.deepEqual(await bek.page.evaluate(audit, true), [], 'tap card');

// ---- the same code cannot be used again
const carol = await t.person('tapcarol'); await t.register(carol, 'Carol Tap', 'carol.tap');
await open(carol); await carol.page.click('button[data-do=tapManual]'); await carol.page.fill('#tapPaste', qrText); await carol.page.click('#tapPasteForm button[type=submit]');
await t.see(carol, 'not valid any more');

// ---- nothing is connected by receiving; one yes is not enough
await bek.page.click('button[data-do=tapConfirm]'); await t.see(bek, 'Waiting for Ana Tap');
await ana.page.waitForFunction(() => document.body.innerText.includes('would like to connect'), null, { timeout: 8000 });
assert.equal((await ana.page.evaluate(() => window.Olora.tap.state.session.status)), 'confirmed');
await ana.page.click('button[data-do=tapConfirm]'); await t.see(ana, 'You are connected');
await bek.page.waitForFunction(() => document.body.innerText.includes('You are connected'), null, { timeout: 8000 });
await t.shot(ana, 'tap-done');
await ana.page.click('button[data-do=tapClose]'); await bek.page.click('button[data-do=tapClose]');

// ---- decline ends it for both and connects no one
await open(carol); await carol.page.click('button[data-do=tapStart]'); await carol.page.waitForSelector('svg.tap-qr'); const link2 = await carol.page.evaluate(() => window.Olora.tap.linkFor(window.Olora.tap.state.token));
await open(ana); await ana.page.click('button[data-do=tapManual]'); await ana.page.fill('#tapPaste', link2); await ana.page.click('#tapPasteForm button[type=submit]'); await ana.page.waitForSelector('button[data-do=tapReject]');
await ana.page.click('button[data-do=tapReject]'); await t.see(ana, 'declined');
await carol.page.waitForFunction(() => document.body.innerText.includes('declined'), null, { timeout: 8000 });

// ---- leaving the screen stops everything: no camera tracks, no open code
await open(bek); await bek.page.click('button[data-do=tapStart]'); await bek.page.waitForSelector('svg.tap-qr');
await bek.page.click('button[data-do=tapClose]'); await bek.page.waitForTimeout(300);
assert.equal(await bek.page.evaluate(() => window.Olora.tap.state.phase), 'idle'); assert.equal(await bek.page.evaluate(() => window.Olora.tap.state.token), '');

// ---- a phone without NFC says so honestly and the code still works
await open(ana); await ana.page.click('button[data-do=tapStart]'); await ana.page.waitForSelector('svg.tap-qr'); await t.see(ana, 'Anyone can use the code');
await t.noSideScroll(ana, 'tap'); await ana.page.click('button[data-do=tapClose]');
// ---- it lives in Settings only, and Back returns there
for (const x of ['Home', 'Connections']) { await t.tab(ana, x); await ana.page.waitForTimeout(500); assert.equal(await ana.page.locator('button[data-do=tapOpen]').count(), 0, x); }
await open(ana); await ana.page.click('button.back'); await t.see(ana, 'Appearance');
await t.stop(); t.done('E2E tap');
