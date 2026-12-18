// Browser e2e: the Living Tree, through the real UI, app and PostgreSQL.
// Usage: node tree.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';

await t.start();
async function join(key, display, uname) {
  const p = await t.person(key); await t.feel(p); await t.register(p, display, uname); await t.confirmEmail(p);
  await t.tab(p, 'Profile'); await p.page.click('button.rowlink:has-text("Privacy")'); await t.toggle(p, 'discoverable', true); await t.toggle(p, 'acceptsIntroductions', true);
  return p;
}
async function connect(from, to) {
  await t.requestConnection(from, to);
  await to.page.reload(); await t.tab(to, 'Connections'); await to.page.click('button[data-do=confirm]'); await to.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]'));
}
const you = await join('tyou', 'Yara Quinn', 'tree.yara');
const ben = await join('tben', 'Ben Okafor', 'tree.ben'), cleo = await join('tcleo', 'Cleo Marsh', 'tree.cleo'), dev = await join('tdev', 'Dev Patel', 'tree.dev');
const goal = await join('tgoal', 'Gita Rao', 'tree.gita'), solo = await join('tsolo', 'Sol Hart', 'tree.sol'), mid = await join('tmid', 'Mira Cole', 'tree.mira'), far = await join('tfar', 'Faraway Fay', 'tree.fay');
await connect(you, ben); await connect(you, cleo); await connect(you, dev);
await connect(ben, goal); await connect(cleo, goal); await connect(ben, solo); await connect(dev, mid); await connect(mid, far);
execFileSync('psql', ['-h', 'localhost', '-p', '55432', '-U', 'wcim_test', 'wcim_test', '-X', '-q', '-c', `UPDATE users SET avatar_url = 'https://photos.example.test/ben.png' WHERE username = 'tree.ben'`], { env: { ...process.env, PGPASSWORD: process.env.PGPASSWORD || 'wcim_test' } });
const page = you.page;
await page.route('https://photos.example.test/ben.png', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4EIwESMolGFxCoEAJJRAQ0BWqzJAAAAAElFTkSuQmCC', 'base64') }));
const treeResp = page.waitForResponse((r) => r.url().includes('/v1/network/tree') && r.status() === 200, { timeout: 30000 }); await page.reload();
await t.tab(you, 'Introduction'); await page.click('button[data-do=introStart]'); await page.waitForSelector('.tree-svg .tr-n.me');
const body = await (await treeResp).text(); assert.ok(!body.includes('Faraway') && !body.includes('tree.fay'), 'the person at the end of a longer path is not in the response');
const J = JSON.parse(body); assert.deepEqual(Object.keys(J.privatePaths[0] || {}), ['introducerId']);

// root, branches, twigs: all real, each person once
assert.equal(await page.locator('.tr-n.me').count(), 1); assert.match(await page.textContent('.tr-n.me'), /You/);
assert.equal(await page.locator('.tr-n.intro').count(), 3, 'three people you know');
assert.equal(await page.locator('.tr-n.dest[aria-label^="Gita Rao"]').count(), 1, 'known by two of your connections, drawn once');
for (const nm of ['Sol Hart', 'Mira Cole']) assert.equal(await page.locator(`.tr-n.dest[aria-label^="${nm}"]`).count(), 1, nm);
assert.ok(await page.locator('.tr-n.priv').count() >= 1, 'a longer path continues as a private branch'); assert.match(await page.textContent('.tr-n.priv'), /Private · not shown/);
assert.ok(!(await page.textContent('.tree')).includes('Faraway') && !(await page.innerHTML('.tree')).includes('tree.fay'), 'no hidden name anywhere in the tree');
assert.equal(await page.locator('.tr-n.intro[aria-label^="Ben Okafor"] image').count(), 1, 'a real photo is drawn'); assert.equal(await page.locator('.tr-n.intro[aria-label^="Cleo"] image').count(), 0, 'no invented portraits');
assert.equal(await page.locator('.tree [style]').count(), 0, 'no inline styles'); assert.ok(await page.locator('.tr-b.ch-good, .tr-b.ch-fair, .tr-b.ch-low').count() >= 3, 'branches carry the classification');
assert.ok(/chance/i.test(await page.getAttribute('.tr-n.dest', 'aria-label')), 'a text equivalent for every branch');
// hit targets and page width
const hit = await page.locator('.tr-n.dest .tr-hit').first().boundingBox(); assert.ok(hit.width >= 44 && hit.height >= 44, `touch target ${hit.width}x${hit.height}`);
await t.noSideScroll(you, 'tree phone');
// at rest: nothing changes on its own
const still = await page.evaluate(() => new Promise((res) => { let n = 0; const o = new MutationObserver((m) => { n += m.length; }); o.observe(document.querySelector('.tree-svg'), { attributes: true, childList: true, subtree: true }); setTimeout(() => { o.disconnect(); res(n); }, 1500); }));
assert.equal(still, 0, 'the tree is still: no spin, pulse or particles');
if (process.env.SHOT_DIR) await page.locator('.tree').screenshot({ path: process.env.SHOT_DIR + '/tree-rest.png' });

// select: highlights the path, keeps the view, opens the detail
const view0 = await page.getAttribute('.tr-vp', 'transform');
await page.locator('.tr-n.dest[aria-label^="Sol Hart"]').click();
assert.equal(await page.locator('.tr-n.sel').count(), 1); assert.equal(await page.locator('.tr-b.on').count(), 2, 'the whole path from you is lit');
assert.ok(await page.locator('.tr-b.dim').count() >= 2, 'other branches are subdued'); assert.equal(await page.getAttribute('.tr-vp', 'transform'), view0, 'the tree stays where it was');
const det = await page.textContent('.tree-detail'); assert.ok(det.includes('Sol Hart') && det.includes('Ben') && /chance/i.test(det), det);
assert.equal(await page.locator('.tree-detail button[data-do=treeAsk]').textContent(), 'Ask Ben to introduce you');
// pan and zoom
const b = await page.locator('.tree-svg').boundingBox();
await page.mouse.move(b.x + 30, b.y + 60); await page.mouse.down(); await page.mouse.move(b.x + 110, b.y + 100, { steps: 5 }); await page.mouse.up();
const panned = await page.getAttribute('.tr-vp', 'transform'); assert.notEqual(panned, view0, 'drag pans'); assert.equal(await page.locator('.tr-n.sel').count(), 1, 'panning does not change the selection');
await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.wheel(0, -300); await page.waitForTimeout(100);
assert.ok(/scale\((1\.[1-9]|[2-3])/.test(await page.getAttribute('.tr-vp', 'transform')), 'wheel zooms in');
await page.click('[data-do=treeZoomOut]'); await page.click('[data-do=treeZoomOut]'); assert.match(await page.getAttribute('.tr-vp', 'transform'), /scale\(0?\.[6-9]|scale\(1\.0/, 'buttons zoom out');
await page.click('[data-do=treeReset]'); assert.equal(await page.getAttribute('.tr-vp', 'transform'), view0, 'reset returns to the start view');
// keyboard
await page.locator('.tr-n.dest[aria-label^="Mira Cole"]').focus(); await page.keyboard.press('Enter'); assert.ok((await page.textContent('.tree-detail')).includes('Mira Cole'), 'Enter selects'); await page.keyboard.press('Escape'); assert.equal(await page.locator('.tr-n.sel').count(), 0, 'Escape clears');
// private node: no request
await page.locator('.tr-n.priv').first().click(); assert.equal(await page.locator('.tree-detail button[data-do=treeAsk]').count(), 0, 'a private path cannot be requested'); assert.match(await page.textContent('.tree-detail'), /Private · not shown/);
// focus on one introducer, then back
await page.locator('.tr-n.intro[aria-label^="Ben Okafor"]').click(); await page.click('[data-do=treeFocus]'); await page.waitForFunction(() => document.querySelectorAll('.tr-n.intro').length === 1);
assert.equal(await page.locator(".tr-n.dest").count(), 2, "only Ben\u2019s people are shown");
await page.click('[data-do=treeBack]'); await page.waitForFunction(() => document.querySelectorAll('.tr-n.intro').length === 3); assert.equal(await page.getAttribute('.tr-vp', 'transform'), view0, 'back keeps the position');
// ask: opens the real form; sending marks the branch pending; no second request
await page.locator('.tr-n.dest[aria-label^="Sol Hart"]').click(); await page.click('[data-do=treeAsk]'); await page.waitForSelector('#composeForm'); await t.see(you, 'Ask Ben Okafor');
await page.fill('#ms', 'Hello, I would like to meet Sol about a project.'); await page.click('#composeForm button[type=submit]'); await t.see(you, 'Request sent');
await t.tab(you, 'Introduction'); await page.click('button[data-do=introStart]'); await page.waitForSelector('.tree-svg');
await page.locator('.tr-n.dest[aria-label^="Sol Hart"]').click(); await page.waitForFunction(() => /Request pending/.test(document.querySelector('.tree-detail').textContent));
assert.ok(await page.locator('.tree-detail button:disabled').count() >= 1 && !(await page.locator('.tree-detail button[data-do=treeAsk]').count()), 'no duplicate request can be started');
if (process.env.SHOT_DIR) await page.locator('.tree').screenshot({ path: process.env.SHOT_DIR + '/tree-sel.png' });
// a large network: no two nodes overlap, and the same data always gives the same places
const big = await page.evaluate(() => {
  const mk = (n, m) => ({ me: { displayName: 'Me', avatarUrl: null }, introducers: Array.from({ length: n }, (_, i) => ({ id: 'i' + i, displayName: 'Intro ' + i, avatarUrl: null, tie: { band: 'building', reasons: [] }, reachable: m, shown: m })),
    destinations: Array.from({ length: n * m }, (_, k) => ({ username: 'u' + k, displayName: 'P ' + k, avatarUrl: null, headline: null, introducerId: 'i' + (k % n), alsoVia: [], chance: { band: 'fair' }, request: null })), privatePaths: [{ introducerId: 'i0' }], more: false });
  const a = window.Olora.treeLayout(mk(14, 12)), b = window.Olora.treeLayout(mk(14, 12)); let min = 1e9;
  for (let i = 0; i < a.nodes.length; i++) for (let j = i + 1; j < a.nodes.length; j++) min = Math.min(min, Math.hypot(a.nodes[i].px - a.nodes[j].px, a.nodes[i].py - a.nodes[j].py));
  return { n: a.nodes.length, min, same: JSON.stringify(a.nodes.map((x) => [x.px, x.py])) === JSON.stringify(b.nodes.map((x) => [x.px, x.py])) };
});
assert.equal(big.n, 14 * 12 + 14 + 2); assert.ok(big.min >= 30, 'nodes never overlap: closest pair ' + big.min); assert.ok(big.same, 'positions are stable');
await t.stop(); t.done('E2E tree');
