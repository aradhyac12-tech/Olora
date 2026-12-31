// Browser e2e: the Home Living Thread. Rendering, loop lifecycle (one loop, paused when hidden / away, released on leaving Home), pointer and touch behaviour, tapping a dot, a real new
// connection, reduced motion, context loss, no-canvas fallback. These are AUTOMATED browser checks on a desktop Chromium; they are not Android device measurements.
// Usage: node thread.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';
import { audit } from './audit.mjs';

await t.start();
const stats = (p) => p.page.evaluate(() => window.Olora.threadStats());
const conn = (i, d) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, status: 'confirmed', relationshipType: 'colleague', confirmedAt: `2026-0${i}-10T10:00:00Z`, introductionsActive: false, other: { id: `u${i}`, displayName: d, username: `u${i}`, avatarUrl: null } });
let list = [];
const ana = await t.person('threadana'); await t.register(ana, 'Ana Thread', 'ana.thread');
// the lifecycle checks below need a thread that is moving, which it does when something real is new: two unread updates (the page's own 'active' mood)
await ana.page.route('**/v1/notifications', async (r) => { if (r.request().method() !== 'GET') return r.continue(); const res = await r.fetch(); const j = await res.json(); j.unread = 2; await r.fulfill({ response: res, json: j }); });
await ana.page.route('**/v1/connections', (r) => (r.request().method() === 'GET' ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ connections: list }) }) : r.continue()));
await ana.page.reload(); await ana.page.waitForSelector('.thread canvas.thread-canvas');
await ana.page.waitForFunction(() => window.Olora.threadStats().live && window.Olora.threadStats().live.w > 100);
let s = await stats(ana);
assert.equal(s.live.dots, 0, 'no connections, no dots (nothing invented)'); assert.equal(await ana.page.locator('.thread .thread-static').count(), 0, 'the canvas replaced the static drawing');
assert.equal(await ana.page.locator('.thread canvas').getAttribute('aria-hidden'), 'true');
assert.ok(s.live.strands >= 6 && s.live.samples >= 40);

// ---- the loop runs, and there is exactly one of it
await ana.page.waitForTimeout(1200); let s2 = await stats(ana); assert.ok(s2.frames > s.frames + 5, 'the thread animates while visible'); assert.equal(s2.loops, 1, 'one animation loop');
// ---- the page redraws often; the same instance carries on
const m0 = s2.mounts;
for (let i = 0; i < 6; i++) await ana.page.evaluate(() => window.Olora.render());
await ana.page.waitForTimeout(200); s2 = await stats(ana); assert.equal(s2.loops, 1, 'redraws never start a second loop'); assert.equal(s2.mounts - s2.destroys, 1, 'one live instance');
// ---- navigating away releases it; coming back builds exactly one
for (let i = 0; i < 5; i++) { await t.tab(ana, 'Profile'); let z = await stats(ana); assert.equal(z.live, null, 'released off Home'); assert.equal(z.loops, 0, 'no loop off Home'); await t.tab(ana, 'Home'); await ana.page.waitForSelector('.thread canvas.thread-canvas'); }
s2 = await stats(ana); assert.equal(s2.mounts - s2.destroys, 1); assert.equal(s2.loops, 1, 'no stale loops after repeated mount and unmount');
// ---- hidden page: the loop stops; visible again: it resumes
await ana.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
await ana.page.waitForTimeout(250); const f1 = (await stats(ana)).frames; await ana.page.waitForTimeout(700); assert.equal((await stats(ana)).frames, f1, 'no frames while the page is hidden');
await ana.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
await ana.page.waitForTimeout(600); assert.ok((await stats(ana)).frames > f1 + 3, 'resumes when visible again');
// ---- pointer: the structure leans toward the pointer and settles back by itself
const box = await ana.page.locator('.thread').boundingBox();
await ana.page.mouse.move(box.x + box.width * 0.9, box.y + box.height / 2); await ana.page.waitForTimeout(500);
let yaw = (await stats(ana)).live.yaw; assert.ok(yaw > 0.05, `leans with the pointer (${yaw})`);
await ana.page.mouse.move(box.x + box.width / 2, box.y - 120); await ana.page.waitForTimeout(3600); yaw = (await stats(ana)).live.yaw; assert.ok(Math.abs(yaw) < 0.03, `returns to the resting composition (${yaw})`);
// ---- a drag turns it (bounded) and it returns on release; vertical movement never starts a drag (page scrolling keeps working)
await ana.page.mouse.move(box.x + 40, box.y + box.height / 2); await ana.page.mouse.down(); await ana.page.mouse.move(box.x + 200, box.y + box.height / 2 + 4, { steps: 8 });
await ana.page.waitForTimeout(300); yaw = (await stats(ana)).live.yaw; assert.ok(yaw > 0.1 && yaw <= 0.9, `drag turns it, bounded (${yaw})`); await ana.page.mouse.up(); await ana.page.mouse.move(box.x + box.width / 2, box.y - 150);
await ana.page.waitForTimeout(3800); assert.ok(Math.abs((await stats(ana)).live.yaw) < 0.03, 'returns after the drag');
assert.equal(await ana.page.evaluate(() => getComputedStyle(document.querySelector('.thread')).touchAction), 'pan-y', 'vertical scrolling stays with the browser');
await ana.page.mouse.move(box.x + 60, box.y + box.height / 2); await ana.page.mouse.down(); await ana.page.mouse.move(box.x + 64, box.y + box.height / 2 + 90, { steps: 6 }); await ana.page.mouse.up();
assert.ok(Math.abs((await stats(ana)).live.yaw) < 0.2, 'a mostly vertical movement is not a drag');

// ---- real data: the dots are the person's confirmed connections, tapping one names them; a new connection ripples once
list = [conn(1, 'Bea Rivers'), conn(2, 'Cal Stone'), conn(3, 'Dee Park')];
await ana.page.evaluate(() => window.Olora.refresh && window.Olora.refresh()); await t.tab(ana, 'Profile'); await t.tab(ana, 'Home');
await ana.page.waitForFunction(() => (window.Olora.threadStats().live || {}).dots === 3, null, { timeout: 8000 });
await ana.page.waitForTimeout(500); let hit = null;
for (let j = 0; j < 3 && !hit; j++) { const d = await ana.page.evaluate((k) => window.Olora.threadDot(k), j); await ana.page.mouse.move(0, 0); await ana.page.mouse.click(d[0], d[1]); await ana.page.waitForTimeout(150); if (await ana.page.locator('.thread-tip:not([hidden])').count()) hit = j; }
assert.notEqual(hit, null, 'tapping a dot opens its note'); const tip = await ana.page.locator('.thread-tip').innerText(); assert.match(tip, /Bea Rivers|Cal Stone|Dee Park/); assert.match(tip, /Connected/);
assert.equal((await stats(ana)).live.selected, hit); await t.shot(ana, 'thread-focus');
await ana.page.click('.thread-tip .tt-x'); await ana.page.waitForTimeout(200); assert.equal(await ana.page.locator('.thread-tip:not([hidden])').count(), 0, 'clear restores the default'); assert.equal((await stats(ana)).live.selected, -1);
list = [...list, conn(4, 'Eli Moon')];
await t.tab(ana, 'Profile'); await t.tab(ana, 'Home'); await ana.page.evaluate(() => window.Olora.refresh && window.Olora.refresh());
await ana.page.waitForFunction(() => (window.Olora.threadStats().live || {}).dots === 4, null, { timeout: 8000 }); assert.ok((await stats(ana)).live.born >= 1, 'the new dot grows in');
// the first load of the same number never ripples (nothing is celebrated that was already there)
for (const w of [320, 390, 768, 1280]) { await ana.page.setViewportSize({ width: w, height: 800 }); await ana.page.waitForTimeout(350); await t.noSideScroll(ana, `thread ${w}`); const b = await ana.page.locator('.thread').boundingBox(); assert.ok(b.height >= 60 && b.x >= 0 && b.x + b.width <= w, `thread fits at ${w}`); const cv = await ana.page.locator('.thread canvas').evaluate((c) => [c.width, c.height]); assert.ok(cv[0] >= 100 && cv[1] >= 30, 'canvas sized'); }
await ana.page.setViewportSize({ width: 844, height: 390 }); await ana.page.waitForTimeout(300); await t.noSideScroll(ana, 'landscape'); assert.ok((await ana.page.locator('.thread').boundingBox()).height >= 60);
assert.equal(await ana.page.evaluate(() => document.querySelector('nav.tabs').getBoundingClientRect().height > 0), true, 'navigation still there');
await ana.page.setViewportSize({ width: 390, height: 844 });
assert.deepEqual(await ana.page.evaluate(audit, false), [], 'home audit'); await t.shot(ana, 'thread-home');

// ---- the same instance survives a long run without growing: sample the loop count and frames over time
const a1 = await stats(ana); await ana.page.waitForTimeout(4000); const a2 = await stats(ana); console.log(`thread draw cost: ${a2.drawMs.toFixed(2)} ms/frame (software-rendered headless Chromium, quality level ${a2.live.level}, ${a2.live.strands} strands)`); assert.ok(a2.drawMs < 12, 'a frame costs well under the 16 ms budget'); assert.equal(a2.loops, 1); assert.equal(a2.mounts - a2.destroys, 1); assert.ok(a2.frames > a1.frames);

// ---- context loss and recovery
await ana.page.evaluate(() => document.querySelector('.thread canvas').dispatchEvent(new Event('contextlost', { cancelable: true })));
await ana.page.waitForTimeout(300); let c = await stats(ana); assert.equal(c.contextLost, 1); const lf = c.frames; await ana.page.waitForTimeout(500); assert.equal((await stats(ana)).frames, lf, 'drawing stops while the context is lost');
await ana.page.evaluate(() => document.querySelector('.thread canvas').dispatchEvent(new Event('contextrestored'))); await ana.page.waitForTimeout(500); assert.ok((await stats(ana)).frames > lf, 'recovers');

// ---- reduced motion: a still picture, no loop, taps still work
const calm = await t.person('threadcalm', t.PHONE, { reducedMotion: 'reduce' }); await t.register(calm, 'Cy Calm', 'cy.calm');
await calm.page.waitForSelector('.thread canvas.thread-canvas'); await calm.page.waitForTimeout(800); const r1 = await stats(calm); await calm.page.waitForTimeout(1200); const r2 = await stats(calm);
assert.equal(r2.live.reduced, true); assert.ok(r2.frames - r1.frames <= 1, 'no continuous animation with reduce motion'); assert.equal(r2.loops, 0);
assert.ok((await calm.page.locator('.thread canvas').evaluate((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v) => v > 0))), 'but a picture is drawn');

// ---- no canvas: the static drawing stays and nothing breaks
const nc = await t.person('threadnocanvas'); await nc.ctx.addInitScript(() => { HTMLCanvasElement.prototype.getContext = function () { return null; }; });
await t.register(nc, 'Nia Nocanvas', 'nia.nocanvas'); await nc.page.waitForSelector('.thread .thread-static'); assert.equal(await nc.page.locator('.thread canvas.thread-canvas').count(), 0);
assert.equal((await stats(nc)).fallback >= 1, true);
// ---- at rest: with nothing waiting and nothing new, the thread holds still, then moves only while it is touched
const rs = await t.person('threadrest'); await t.register(rs, 'Rae Still', 'rae.still'); await rs.page.waitForSelector('.thread canvas.thread-canvas');
await rs.page.waitForFunction(() => window.Olora.threadStats().live && window.Olora.threadStats().live.w > 100); await rs.page.waitForTimeout(2500);
let q0 = await stats(rs); await rs.page.waitForTimeout(1500); let q1 = await stats(rs); assert.equal(q1.frames, q0.frames, 'a quiet thread draws nothing'); assert.equal(q1.loops, 0, 'and runs no loop');
const rb = await rs.page.locator('.thread').boundingBox(); await rs.page.mouse.move(rb.x + rb.width * 0.3, rb.y + rb.height / 2); await rs.page.mouse.move(rb.x + rb.width * 0.6, rb.y + rb.height / 2, { steps: 6 }); await rs.page.waitForTimeout(400);
assert.ok((await stats(rs)).frames > q1.frames + 3, 'touching it wakes it'); await rs.page.mouse.move(rb.x + rb.width / 2, rb.y - 150); await rs.page.waitForTimeout(5000);
q0 = await stats(rs); await rs.page.waitForTimeout(1000); assert.equal((await stats(rs)).frames, q0.frames, 'and it settles back to rest by itself');
// ---- signed out: the thread is on every screen (sign in, create account, forgotten password), alive, decoration only, and never makes the page scroll sideways
const so = await t.person('threadout'); await so.page.goto(t.base);
const drawn = async (what) => { await so.page.waitForFunction(() => { const c = document.querySelector('.auth-thread canvas'); return c && c.width > 100 && c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v) => v > 0); }, null, { timeout: 8000 }).catch(() => assert.fail(`no thread on ${what}`)); await t.noSideScroll(so, what); assert.equal((await stats(so)).live.dots, 0, 'it claims no connections'); };
await drawn('sign in'); const sf = (await stats(so)).frames; await so.page.waitForTimeout(700); assert.ok((await stats(so)).frames > sf + 3, 'it moves');
await so.page.setViewportSize({ width: 320, height: 640 }); await drawn('sign in at 320'); await so.page.setViewportSize(t.PHONE); await so.page.click('#swap'); await drawn('create account'); await so.page.click('#swap'); await so.page.click('[data-do=forgot]'); await drawn('forgotten password'); await t.shot(so, 'thread-forgot');
await t.stop(); t.done('E2E thread');
