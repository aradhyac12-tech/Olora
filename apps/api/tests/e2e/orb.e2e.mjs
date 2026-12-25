// Browser e2e: the connection orb, through the real UI, app and PostgreSQL.
// Usage: node orb.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';

await t.start();
const people = {};
async function join(key, display, uname) {
  const p = people[key] = await t.person(key); await t.feel(p); await t.register(p, display, uname); await t.confirmEmail(p);
  await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")'); await t.toggle(p, 'discoverable', true); await t.toggle(p, 'acceptsIntroductions', true);
  return p;
}
/** The orb is at the top of Connections; 'Discover' in this file means that screen. */
const tab = async (p, label) => t.tab(p, label === 'Discover' ? 'Connections' : label);
async function connect(from, to) {
  await t.requestConnection(from, to);
  await to.page.reload(); await t.tab(to, 'Connections'); await to.page.click('button[data-do=confirm]'); await to.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]'));
}
const you = await join('you', 'Yara Quinn', 'orb.yara');
await t.tab(you, 'Connections'); await t.see(you, 'Your network starts with people you know.');
await you.page.waitForSelector('canvas.orb3d'); await t.see(you, 'People who confirm you will appear here.'); // an empty shell around you, and nobody made up
assert.equal(await you.page.locator('#orbList').count(), 0, 'no list of nobody');
await you.page.waitForTimeout(900); await t.shot(you, 'orb-0-empty');
await you.page.click('.orb3d-acts button[data-do=tab]'); await you.page.waitForSelector('canvas.orb3d', { state: 'detached' }); await you.page.waitForSelector('#findForm');
const goal = await join('goal', 'Gita Rao', 'orb.gita'), ben = await join('ben', 'Ben Okafor', 'orb.ben'), cleo = await join('cleo', 'Cleo Marsh', 'orb.cleo');
const dev = await join('dev', 'Dev Patel', 'orb.dev'), hidden = await join('hid', 'Hiddenperson Zed', 'orb.hidden');
await connect(ben, goal); await connect(cleo, goal); await connect(hidden, goal); await connect(dev, hidden);
await connect(you, ben); await connect(you, cleo); await connect(you, dev);

// ---- your own orb
const page = you.page, canvas = 'canvas.orb3d', says = async () => (await page.textContent('.orb3d-sub')).trim();
/** What is drawn right now, as one number: changes when the picture changes. */
const drawn = () => page.evaluate((q) => { const c = document.querySelector(q), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let h = 0; for (let i = 0; i < d.length; i += 97) h = (h * 31 + d[i]) | 0; return h; }, canvas);
await page.reload(); await tab(you, 'Discover'); await page.waitForSelector(canvas);
await t.see(you, '3 people. Drag to spin it'); assert.match(await page.getAttribute(canvas, 'aria-label'), /^3 people you are connected to/); assert.equal(await page.getAttribute(canvas, 'role'), 'img');
const a0 = await drawn(); await page.waitForTimeout(400); assert.notEqual(await drawn(), a0, 'it turns slowly by itself');
// the written list: the same people, searchable, each with the same action
await page.click('#orbList summary'); assert.deepEqual((await page.locator('#orbList .orb-item strong').allInnerTexts()).map((x) => x.trim()).sort(), ['Ben Okafor', 'Cleo Marsh', 'Dev Patel']);
await page.fill('#orbQ', 'cleo'); await page.dispatchEvent('#orbQ', 'change'); await page.waitForTimeout(300);
assert.equal(await page.locator('.orblist .orb-item:not([hidden])').count(), 1, 'search narrows the list'); assert.match(await page.textContent('#orbQn'), /1 person found/);
await page.evaluate(() => { window.Olora.state.conns = window.Olora.state.conns.map((c, i) => (i ? c : { ...c, displayName: 'Ben Okafor-Lee' })); window.Olora.render(); }); assert.equal(await page.inputValue('#orbQ'), 'cleo'); assert.equal(await page.locator('.orblist .orb-item:not([hidden])').count(), 1, 'a redraw keeps the search'); await page.evaluate(() => { window.Olora.stale('conns'); window.Olora.render(); });
await page.fill('#orbQ', ''); await page.dispatchEvent('#orbQ', 'change'); await page.click('#orbList summary'); await t.shot(you, 'orb-1-mine'); await t.noSideScroll(you, 'connections orb');
// taking hold of it can be felt, and dragging is not choosing
await page.locator(canvas).scrollIntoViewIfNeeded(); const box = await page.locator(canvas).boundingBox(), mid = [box.x + box.width / 2, box.y + box.height / 2];
await t.forget(you); await page.mouse.move(mid[0] - 80, mid[1]); await page.mouse.down(); await page.mouse.move(mid[0] + 80, mid[1], { steps: 6 }); await page.mouse.up();
assert.equal((await t.felt(you))[0], '4', 'a light tap as it is taken hold of'); assert.match(await says(), /^3 people/, 'a drag chooses nobody');
// tap a person: they come to the front and are named; they move, so fingers land on a grid until one does
let chosen = null; await page.waitForTimeout(1500);
for (let round = 0; round < 4 && !chosen; round++) for (const [dx, dy] of [[0, 0], [0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5], [0.45, 0.45], [-0.45, 0.45], [0.45, -0.45], [-0.45, -0.45], [0.85, 0], [-0.85, 0], [0, 0.85], [0, -0.85]]) {
  const r = Math.min(box.width, box.height) * 0.36; await page.mouse.click(mid[0] + dx * r, mid[1] + dy * r, { delay: 60 }); await page.waitForTimeout(360); // slower than a double tap, which goes inside
  const m = (await says()).match(/^(Ben Okafor|Cleo Marsh|Dev Patel)/); if (m) { chosen = m[1]; break; }
}
assert.ok(chosen, 'a tapped person is named'); assert.ok((await t.felt(you)).includes('14'), 'choosing someone is felt more firmly than a turn'); assert.equal(await page.locator('dialog[open]').count(), 0, 'choosing only shows who it is');
// the list opens that connection's own details
await page.click('#orbList summary'); await page.click('#orbList .orb-item button >> nth=0'); await page.waitForSelector('button[data-do=connMore][aria-expanded=true]');
assert.equal(await page.locator(canvas).count(), 1, 'one orb on the connections screen');

// ---- the route to one person
await t.lookup(you, goal.username); await t.see(you, 'Connect'); await page.waitForSelector(canvas, { state: 'detached' });
await t.click(you, 'Back'); await tab(you, 'Discover'); await page.waitForSelector(canvas); // your orb is on Connections
const sqlRun = (q) => execFileSync('psql', [process.env.DATABASE_URL, '-X', '-q', '-t', '-A', '-c', q]).toString().trim();
sqlRun(`UPDATE users SET avatar_url = 'https://photos.example.test/ben.png' WHERE username = 'orb.ben'`);
await page.route('https://photos.example.test/ben.png', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAr7Z5jwAAAAASUVORK5CYII=', 'base64') }));
await t.lookup(you, goal.username); await t.click(you, 'Yes, this is them'); await t.click(you, 'Request introduction');
await page.waitForSelector('.rr-list');
const rowsN = await page.locator('.rr-row').count(); assert.equal(rowsN, 3, 'one row per route: two mutual connections and one longer path');
assert.equal(await page.locator('.rr-row.long').count(), 1); assert.ok(await page.locator('.rr:last-child .rr-row.long').count() === 1, 'the path that cannot be asked comes last');
const longTxt = await page.textContent('.rr-row.long'); assert.ok(longTxt.includes('Private · not shown'), 'the hidden end is labelled exactly'); assert.ok(!/chance/i.test(longTxt), 'a private path shows no chance label');
const everything = await page.content(); assert.ok(!everything.includes('Hiddenperson') && !everything.includes('orb.hidden') && !everything.includes('Hidden'), 'the person two steps away is never sent, shown, labelled or kept in the page');
assert.equal(await page.locator('.rr-list [style]').count(), 0, 'no inline styles in the route list');
assert.equal(await page.locator('.rr-row[aria-pressed=true]').count(), 1, 'exactly one route is selected'); assert.ok(await page.locator('.rr.on > .rr-detail').count() === 1, 'its detail sits directly under that row');
assert.ok((await page.textContent('.rr.on .rr-detail')).includes('Why this route?'));
// real photos: Ben has one, nobody gets initials or a generated portrait
assert.ok(await page.locator('.rr-row:has-text("Ben") img.rr-ph').count() >= 1, 'a real profile photo is drawn'); assert.ok(await page.locator('.rr-row:has-text("Ben") img.rr-ph').evaluateAll((els) => els.some((i) => i.naturalWidth > 0)), 'and it loaded');
assert.ok(await page.locator('.rr-ph.none').count() >= 3, 'people without a photo get the plain silhouette'); assert.equal(await page.locator('.rr-ph.none:has-text("Y")').count(), 0, 'never initials');
// sizes and labels
for (const b of await page.locator('.rr-row').all()) { const bb = await b.boundingBox(); assert.ok(bb.height >= 44 && bb.width >= 44, 'every route is a 44px+ target'); const lab = await b.getAttribute('aria-label'); assert.ok(lab && !/Hidden/.test(lab), 'it has a clean screen-reader label'); }
assert.ok((await page.getAttribute('.rr.on .rr-row', 'aria-label')).endsWith('Selected'));
await page.waitForTimeout(300); await t.shot(you, 'orb-2-route'); await t.noSideScroll(you, 'route list');
if (process.env.SHOT_DIR) { await page.locator('#routes').screenshot({ path: process.env.SHOT_DIR + '/route.png' }); await page.setViewportSize(t.DESKTOP); await page.waitForTimeout(300); await t.noSideScroll(you, 'route list on desktop'); await page.locator('#routes').screenshot({ path: process.env.SHOT_DIR + '/route-desktop.png' }); await page.setViewportSize(t.PHONE); await page.waitForTimeout(200); }
// keyboard: focus a route, press Enter, it becomes the selected one and opens its detail
await page.focus('.rr-row.long'); await page.keyboard.press('Enter'); await page.waitForSelector('.rr-row.long[aria-pressed=true]');
const longDetail = await page.textContent('.rr.on .rr-detail'); assert.ok(longDetail.includes('The rest of the path is private'), 'a longer path says it is private'); assert.equal(await page.locator('.rr.on .rr-detail button').count(), 0, 'a longer path cannot be asked'); assert.ok(!/Hidden/.test(longDetail));
await page.click('.rr-row:has-text("Ben")'); await page.waitForSelector('.rr.on .rr-detail button[data-do=ask]');
{ const d = await page.textContent('.rr.on .rr-detail'); assert.ok(d.includes('You are connected to Ben Okafor.'), 'it explains your own tie'); assert.ok(d.includes('not a promise'), 'it is honest that it is an estimate'); assert.match(await page.textContent('.rr.on .rr-head'), /(Good|Fair|Lower) chance/); assert.ok(!/answers within|handled introductions/i.test(d), 'nothing about how the other person behaves with others'); assert.ok((await (await page.$('.rr-ask')).boundingBox()).height >= 44); }
await page.click('.rr-ask'); await page.waitForSelector('#composeForm'); await t.see(you, 'Ask Ben Okafor');

// ---- other widths, dark, reduced motion
await page.setViewportSize(t.DESKTOP); await tab(you, 'Discover'); // a second tap on Discover goes back to your own orb
await page.waitForSelector('#composeForm', { state: 'detached' }); assert.equal(await page.locator('#requestForm').count(), 0); await page.waitForSelector(canvas); await page.waitForTimeout(500); await t.shot(you, 'orb-4-desktop'); await t.noSideScroll(you, 'desktop orb');
await page.setViewportSize({ width: 320, height: 700 }); await page.emulateMedia({ colorScheme: 'dark' }); await page.waitForTimeout(500); await t.shot(you, 'orb-5-dark-320'); await t.noSideScroll(you, 'small orb');
await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' }); await page.reload(); await tab(you, 'Discover'); await page.waitForSelector(canvas); await page.waitForTimeout(500);
const r0 = await drawn(); await page.waitForTimeout(500); assert.equal(await drawn(), r0, 'does not move by itself when reduced motion is asked for');

// modes: the same single orb, read as everyone / newly confirmed / oldest first
await page.emulateMedia({ reducedMotion: 'no-preference' }); await page.reload(); await tab(you, 'Discover'); await page.waitForSelector(canvas);
for (const k of ['new', 'history', 'all']) { await page.click(`button[data-do=orbMode][data-k=${k}]`); await page.waitForSelector(`button[data-do=orbMode][data-k=${k}][aria-pressed=true]`); assert.equal(await page.locator(canvas).count(), 1, 'still one orb'); assert.match(await says(), /^3 people/, `${k}: all three were confirmed today`); }
await t.stop(); t.done('E2E orb');
