// Browser e2e: dragging a question sheet away and pulling a screen down to refresh, with real touch input, and what each one
// makes the phone do. Usage: node gestures.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const tess = await t.person('gesturetess', t.PHONE, { hasTouch: true, isMobile: true }), page = tess.page;
await page.emulateMedia({ reducedMotion: 'no-preference' }); await t.feel(tess);
await t.register(tess, 'Tess Iyer', 'tess.iyer');
const cdp = await tess.ctx.newCDPSession(page);
const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
/** One finger from (x, y) through the listed heights. */
async function drag(x, y, ys, { pause = 16, hold = 0, lift = true } = {}) {
  await touch('touchStart', x, y); let at = y;
  for (const next of ys) { for (let i = 1; i <= 8; i++) { await touch('touchMove', x, at + (next - at) * i / 8); await page.waitForTimeout(pause); } at = next; }
  if (hold) await page.waitForTimeout(hold);
  if (lift) await touch('touchEnd');
}

// ---- pull to refresh
await t.tab(tess, 'Connections'); await t.see(tess, 'Your network starts with people you know'); await page.waitForTimeout(500);
const asked = []; page.on('request', (r) => { if (r.url().includes('/v1/connections')) asked.push(r.url()); });
await t.forget(tess); await drag(195, 130, [180], { hold: 150 }); await page.waitForTimeout(500);
assert.equal(asked.length, 0, 'a short pull does nothing'); assert.deepEqual(await t.felt(tess), []);
await drag(195, 130, [430, 150], { hold: 150 }); await page.waitForTimeout(500);
assert.equal(asked.length, 0, 'pulled past the point and back: nothing'); assert.deepEqual(await t.felt(tess), ['14', '6'], 'felt crossing, and crossing back');
await t.forget(tess); await drag(195, 130, [430], { lift: false }); assert.ok(await page.locator('.ptr.on.armed').count()); await t.shot(tess, '1-pulling');
await touch('touchEnd'); await page.waitForSelector('.ptr.busy'); await page.waitForSelector('.ptr:not(.on)', { state: 'attached' });
assert.equal(asked.length, 1, 'asked the server again, once'); assert.deepEqual(await t.felt(tess), ['14']); await t.see(tess, 'Your network starts with people you know');
await page.waitForFunction(() => document.querySelector('p.sr[role=status]').textContent === 'Up to date');
await page.waitForTimeout(500);
// without a connection it says so and keeps the screen
await page.route('**/v1/**', (r) => r.abort()); await drag(195, 130, [430]); await t.see(tess, 'Could not refresh'); assert.ok(await page.locator('.tabs').count()); await page.unroute('**/v1/**');
// an answer cut off part-way counts as a failure and leaves the screen as it was
await t.see(tess, 'Your network starts with people you know'); await page.waitForTimeout(500);
await page.route('**/v1/**', (r) => r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: '{"conn' }) : r.continue());
await drag(195, 130, [430]); await t.see(tess, 'Could not refresh'); assert.ok(await page.locator('.tabs').count()); await t.see(tess, 'Your network starts with people you know'); await page.unroute('**/v1/**'); await page.waitForTimeout(500);
// the page still scrolls, and a pull that starts lower down only scrolls
await page.setViewportSize({ width: 390, height: 520 }); await t.tab(tess, 'Profile'); await page.waitForTimeout(600);
await drag(195, 400, [150]);
await page.waitForFunction(() => window.scrollY > 40, null, { timeout: 5000 });
asked.length = 0; await t.forget(tess); await drag(195, 300, [420]); await page.waitForTimeout(500); assert.deepEqual(await t.felt(tess), [], 'not from part-way down the page');
await page.setViewportSize(t.PHONE);

// ---- the question sheet
await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(300);
await page.tap('button.rowlink:has-text("Settings")'); await page.tap('button.rowlink:has-text("Account & Security")'); await page.waitForSelector('button[data-do=outAll]');
const open = async () => { await page.locator('button[data-do=outAll]').tap(); await page.waitForSelector('dialog.sheet[open]'); await page.waitForTimeout(300); return page.locator('dialog.sheet').boundingBox(); };
let box = await open(); const x = box.x + box.width / 2;
await t.forget(tess); await drag(x, box.y + 40, [box.y + 80], { hold: 150 }); await page.waitForTimeout(500);
assert.equal(await page.locator('dialog.sheet').count(), 1, 'a small drag springs back'); assert.equal((await page.locator('dialog.sheet').boundingBox()).y, box.y); assert.deepEqual(await t.felt(tess), []);
// a drag that starts on the red button neither presses it nor, once undone, closes the sheet
const red = await page.locator('button[data-sheet=yes]').boundingBox();
await drag(x, red.y + 20, [red.y + 200, red.y + 24], { hold: 150 }); await page.waitForTimeout(500);
assert.equal(await page.locator('dialog.sheet').count(), 1); assert.equal(await page.locator('.tabs').count(), 1, 'the dragged button was not pressed'); assert.deepEqual(await t.felt(tess), ['14', '6']);
await t.forget(tess); await drag(x, box.y + 30, [box.y + 200], { lift: false }); await t.shot(tess, '2-sheet'); await touch('touchEnd');
await page.waitForSelector('dialog.sheet', { state: 'detached' }); assert.equal(await page.locator('.tabs').count(), 1, 'dragging away means cancel'); assert.equal((await t.felt(tess))[0], '14');
// a quick flick is enough; ordinary taps still work
box = await open(); await touch('touchStart', x, box.y + 30); for (const y of [45, 70, 100]) { await touch('touchMove', x, box.y + y); await page.waitForTimeout(12); } await touch('touchEnd'); await page.waitForSelector('dialog.sheet', { state: 'detached' });
await open(); await page.locator('button[data-sheet=no]').tap(); await page.waitForSelector('dialog.sheet', { state: 'detached' });
await open(); await page.locator('button[data-sheet=yes]').tap(); await page.waitForSelector('#authForm');
// signed out there is nothing to refresh
await t.forget(tess); await drag(195, 130, [430]); await page.waitForTimeout(300); assert.equal(await page.locator('.ptr.on').count(), 0);
await t.stop(); t.done('E2E gestures');
