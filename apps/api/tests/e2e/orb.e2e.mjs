// Browser e2e: the connection orb, through the real UI, app and PostgreSQL.
// Usage: node orb.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import * as t from './support.mjs';

await t.start();
const people = {};
async function join(key, display, uname) {
  const p = people[key] = await t.person(key); await t.feel(p); await t.register(p, display, uname); await t.confirmEmail(p);
  await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")'); await t.toggle(p, 'discoverable', true); await t.toggle(p, 'acceptsIntroductions', true);
  return p;
}
/** The orb sits in a folded section below the search; opening Discover here also opens that section. */
const tab = async (p, label) => { await t.tab(p, label === 'Discover' ? 'Connections' : label); if (label === 'Discover') { await p.page.waitForSelector('#orbFold'); if (!(await p.page.locator('#orbFold[open]').count())) await p.page.click('#orbFold summary'); } };
async function connect(from, to) {
  await t.requestConnection(from, to);
  await to.page.reload(); await t.tab(to, 'Connections'); await to.page.click('button[data-do=confirm]'); await to.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]'));
}
const you = await join('you', 'Yara Quinn', 'orb.yara');
await t.tab(you, 'Connections'); await t.see(you, 'Your network starts with people you know.');
await tab(you, 'Discover'); await t.see(you, 'Your orb starts with one person'); await you.page.waitForSelector('.orb-canvas[data-points]');
assert.equal(await you.page.getAttribute('.orb-canvas', 'data-points'), '[]', 'nobody is drawn who is not connected to you');
await you.page.waitForTimeout(900); await t.shot(you, 'orb-0-empty');
await you.page.click('.orb-info button[data-do=go]'); await you.page.waitForSelector('.orb', { state: 'detached' }); await t.click(you, 'Back');
const goal = await join('goal', 'Gita Rao', 'orb.gita'), ben = await join('ben', 'Ben Okafor', 'orb.ben'), cleo = await join('cleo', 'Cleo Marsh', 'orb.cleo');
const dev = await join('dev', 'Dev Patel', 'orb.dev'), hidden = await join('hid', 'Hiddenperson Zed', 'orb.hidden');
await connect(ben, goal); await connect(cleo, goal); await connect(hidden, goal); await connect(dev, hidden);
await connect(you, ben); await connect(you, cleo); await connect(you, dev);

// ---- your own orb
const page = you.page, canvas = '.orb-canvas', info = () => page.textContent('.orb-info');
if (process.env.ORB_CPU_THROTTLE) { const cdp = await you.ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.ORB_CPU_THROTTLE) }); console.log('orb: CPU throttled x' + process.env.ORB_CPU_THROTTLE); } // simulated main-thread load
const frames = async () => Number(await page.getAttribute(canvas, 'data-frames'));
const points = async () => JSON.parse(await page.getAttribute(canvas, 'data-points'));
await page.reload(); await tab(you, 'Discover'); await page.waitForSelector(canvas);
await t.see(you, '3 people connected to you');
assert.equal((await points()).length, 3);
const f0 = await frames(); await page.waitForTimeout(600); assert.ok(await frames() > f0 + 5, 'turns while on screen');
await page.waitForTimeout(1200); await t.shot(you, 'orb-1-mine'); await t.noSideScroll(you, 'home orb');
await page.click('button.orb-pause'); await page.waitForTimeout(900);
const f1 = await frames(); await page.waitForTimeout(500); assert.equal(await frames(), f1, 'draws nothing while still');
// drag turns it
const before = await points(); const box = await page.locator(canvas).boundingBox();
await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 6 }); await page.waitForTimeout(150); await page.mouse.up(); await page.waitForTimeout(300);
assert.notDeepEqual(await points(), before, 'drag turns the orb');
// tap a person
await page.mouse.move(0, 0); await page.waitForTimeout(200);
const front = (await points()).slice().sort((a, b) => b[2] - a[2])[0];
await page.locator(canvas).click({ position: { x: front[0], y: front[1] } });
await page.waitForSelector('.orb-info button[data-do=orbManage]');
const chosen = (await page.textContent('.orb-info strong')).trim(); assert.ok(['Ben Okafor', 'Cleo Marsh', 'Dev Patel'].includes(chosen), chosen);
// keyboard
await page.focus(canvas); await page.keyboard.press('Escape'); await t.see(you, 'Tap a person');
await page.keyboard.press('ArrowRight'); const first = (await info()).slice(0, 10); await page.keyboard.press('ArrowRight'); assert.notEqual((await info()).slice(0, 10), first);
await page.click('button[data-do=orbManage]'); await page.waitForSelector('button[data-do=connMore][aria-expanded=true]');
assert.equal(await page.locator('.orb').count(), 1, 'one orb on the connections screen');
await tab(you, 'Discover'); await page.waitForSelector(canvas); assert.equal(await page.locator('.orb').count(), 1, 'one orb survives redraws');

// ---- a throw: it glides, ticks as people pass, and comes to rest on someone with one firmer tap
await page.reload(); await tab(you, 'Discover'); await page.waitForSelector(canvas); await page.waitForTimeout(1400);
await page.locator(canvas).scrollIntoViewIfNeeded(); const area = await page.locator(canvas).boundingBox(), mid = area.y + area.height * 0.82;
const spinTo = async (from, to, steps, pause) => { await page.mouse.move(area.x + area.width * from, mid); await page.mouse.down(); for (let i = 1; i <= steps; i++) { await page.mouse.move(area.x + area.width * (from + (to - from) * i / steps), mid); await page.waitForTimeout(pause); } };
await t.forget(you); await spinTo(0.1, 0.9, 6, 12); await page.mouse.up();
const let1 = await points(); await page.waitForTimeout(150); assert.notDeepEqual(await points(), let1, 'keeps turning after the finger has left');
await page.waitForFunction(() => window.__felt.some((x) => x.v === '12'), null, { timeout: 4000 });
const sensed = await t.felt(you); assert.equal(sensed[0], '6', 'a tap as it is taken hold of'); assert.ok(sensed.filter((x) => x === '4').length >= 1, `ticks as people pass: ${sensed}`);
assert.equal(sensed.filter((x) => x === '12').length, 1, 'lands once');
const gaps = await page.evaluate(() => window.__felt.filter((x) => x.v === '4').map((x) => x.at).map((a, i, all) => i ? a - all[i - 1] : 999)); assert.ok(gaps.every((g) => g >= 70), `ticks never run together: ${gaps}`);
await page.waitForTimeout(250); const rest = await points(); await page.waitForTimeout(400);
const drift = Math.max(...(await points()).map((p, i) => Math.abs(p[0] - rest[i][0]))); assert.ok(drift <= 6, `holds still where it landed, moved ${drift}px`);
// catching a spinning orb stops it without choosing anyone
await spinTo(0.05, 0.95, 8, 8); await page.mouse.up(); await page.waitForTimeout(40); await t.forget(you);
const touchAt = await page.evaluate(() => performance.now()); await page.mouse.down(); await page.mouse.up();
{ // the still-coasting orb may legitimately tick as people pass BEFORE the touch (seen under 4x CPU load); the catch itself gives exactly one grab and nothing after it
  const log = await page.evaluate(() => window.__felt.map((x) => ({ v: x.v, at: x.at })));
  assert.deepEqual(log.filter((x) => x.v === '6').length, 1, `one grab on the catch: ${JSON.stringify(log)}`);
  const g = log.findIndex((x) => x.v === '6');
  assert.equal(g, log.length - 1, `nothing after the catch: ${JSON.stringify(log)}`);
  assert.ok(log.slice(0, g).every((x) => x.v === '4' && x.at <= touchAt), `only coast ticks, all before the touch: ${JSON.stringify(log)}`);
} assert.equal(await page.locator('.orb-info button[data-do=orbManage]').count(), 0, 'a catch is not a choice');
// a finger that stops before lifting throws nothing
await spinTo(0.2, 0.5, 4, 12); await page.waitForTimeout(250); await page.mouse.up(); await page.waitForTimeout(900); const still = await points(); await page.waitForTimeout(300);
assert.ok(Math.max(...(await points()).map((p, i) => Math.abs(p[0] - still[i][0]))) <= 6);
await tab(you, 'Discover'); await page.waitForSelector(canvas);

// ---- the route to one person
await t.lookup(you, goal.username); await t.see(you, 'Is this the person'); await page.waitForSelector('.orb', { state: 'detached' });
await t.click(you, 'No, not this person'); await tab(you, 'Discover'); await page.waitForSelector(canvas); // your orb is on Connections
await t.lookup(you, goal.username); await t.click(you, 'Yes, this is them'); await t.click(you, 'Request introduction');
await page.waitForSelector(canvas); await t.see(you, '2 mutual connections can introduce you'); await t.see(you, '1 longer path too');
assert.equal((await points()).length, 3, 'only first-step people can be chosen');
const everything = await page.content(); assert.ok(!everything.includes('Hiddenperson') && !everything.includes('orb.hidden'), 'the person two steps away is never sent or shown');
await page.waitForTimeout(800); await t.shot(you, 'orb-2-route'); await t.noSideScroll(you, 'route orb');
assert.equal(await page.locator('.orb').count(), 1, 'the home orb steps aside for the route');
await page.focus(canvas);
let asked = false;
for (let i = 0; i < 3; i++) { await page.keyboard.press('ArrowRight'); if ((await info()).includes('Dev Patel')) { assert.equal(await page.locator('.orb-info button').count(), 0, 'a longer path cannot be asked'); assert.ok((await info()).includes('stays private')); } }
for (let i = 0; i < 3 && !asked; i++) { await page.keyboard.press('ArrowRight'); if ((await info()).includes('Ben Okafor')) asked = true; }
assert.ok(asked); await page.waitForTimeout(700); await t.shot(you, 'orb-3-selected');
await page.click('.orb-info button[data-do=ask]'); await page.waitForSelector('#composeForm'); await t.see(you, 'Ask Ben Okafor');

// ---- other widths, dark, reduced motion
await page.setViewportSize(t.DESKTOP); await tab(you, 'Discover'); // a second tap on Discover goes back to your own orb
await page.waitForSelector('#composeForm', { state: 'detached' }); assert.equal(await page.locator('#requestForm').count(), 0); await page.waitForSelector(canvas); await page.waitForTimeout(500); await t.shot(you, 'orb-4-desktop'); await t.noSideScroll(you, 'desktop orb');
await page.setViewportSize({ width: 320, height: 700 }); await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(500); await t.shot(you, 'orb-5-dark-320'); await t.noSideScroll(you, 'small orb');
await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' }); await page.reload(); await tab(you, 'Discover'); await page.waitForSelector(canvas); await page.waitForTimeout(500);
const r0 = await frames(); await page.waitForTimeout(500); assert.equal(await frames(), r0, 'does not move by itself when reduced motion is asked for');
assert.equal((await page.textContent('button.orb-pause')).trim(), 'Play');

// modes: the same single orb, read as everyone / newly confirmed / oldest first
await page.emulateMedia({ reducedMotion: 'no-preference' }); await page.reload(); await tab(you, 'Discover'); await page.waitForSelector(canvas);
const count = async () => JSON.parse(await page.getAttribute('.orb-canvas', 'data-points')).length;
const all = await count(); assert.ok(all >= 1);
await page.click('button[data-do=orbMode][data-k=new]'); await page.waitForTimeout(400); assert.equal(await page.locator('.orb').count(), 1, 'still one orb'); assert.ok(await count() <= all, 'new shows only people confirmed in the last 30 days');
await page.click('button[data-do=orbMode][data-k=history]'); await page.waitForTimeout(400); assert.equal(await count(), all, 'history shows everyone');
await page.click('button[data-do=orbMode][data-k=all]'); await page.waitForTimeout(300); assert.equal(await page.locator('button[data-k=all][aria-pressed=true]').count(), 1);
await t.stop(); t.done('E2E orb');
