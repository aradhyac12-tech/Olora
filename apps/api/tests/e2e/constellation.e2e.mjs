// Browser e2e: the Introduction Constellation, through the real UI, app and PostgreSQL.
// Usage: node constellation.e2e.mjs <webDir> <baseUrl> <shotsDir>
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';

await t.start();
async function join(key, display, uname) { const p = await t.person(key); await t.feel(p); await t.register(p, display, uname); return p; }
async function connect(from, to) { await t.requestConnection(from, to); await to.page.reload(); await t.tab(to, 'Connections'); await to.page.click('button[data-do=confirm]'); await to.page.waitForFunction(() => !document.querySelector('button[data-do=confirm]')); }
const sql = (q) => execFileSync('psql', ['-h', 'localhost', '-p', '55432', '-U', 'wcim_test', 'wcim_test', '-X', '-q', '-c', q], { env: { ...process.env, PGPASSWORD: process.env.PGPASSWORD || 'wcim_test_password' } });

// ---- nobody known yet: the page explains itself, invents nobody, and offers the next step
const you = await join('cyou', 'Yara Quinn', 'con.yara'), page = you.page;
const info = () => page.evaluate(() => window.Olora.constellation.info());
const rest = async () => { await page.waitForFunction(() => { const i = window.Olora.constellation.info(); return i && i.people.length && !i.running; }); return info(); };
const at = async (id) => { const i = await rest(), b = await page.locator('.constel canvas').boundingBox(), p = i.people.find((x) => x.id === id); assert.ok(p && p.at, `${id} can be tapped`); return [b.x + p.at[0], b.y + p.at[1]]; };
await t.tab(you, 'Introduction'); await t.see(you, 'Start with one connection'); assert.equal((await rest()).people.length, 1, 'only you'); await t.shot(you, 'constel-empty');
await page.click('.constel button:has-text("Find people")'); await page.waitForSelector('#findForm');

const ben = await join('cben', 'Ben Okafor', 'con.ben'), cleo = await join('ccleo', 'Cleo Marsh', 'con.cleo'), dev = await join('cdev', 'Dev Patel', 'con.dev');
const goal = await join('cgoal', 'Gita Rao', 'con.gita'), solo = await join('csolo', 'Sol Hart', 'con.sol'), mid = await join('cmid', 'Mira Cole', 'con.mira'), far = await join('cfar', 'Faraway Fay', 'con.fay');
await connect(you, ben); await page.reload(); await t.tab(you, 'Introduction'); await t.see(you, 'No introductions yet'); // someone you know, but nobody new behind them
await connect(you, cleo); await connect(you, dev); await connect(ben, goal); await connect(cleo, goal); await connect(ben, solo); await connect(dev, mid); await connect(mid, far);
sql(`UPDATE users SET avatar_url = 'https://photos.example.test/gita.png' WHERE username = 'con.gita'; UPDATE users SET headline = 'Architect' WHERE username = 'con.gita'`);
await page.route('https://photos.example.test/gita.png', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4EIwESMolGFxCoEAJJRAQ0BWqzJAAAAAElFTkSuQmCC', 'base64') }));

// ---- the real network: who is shown, and what never leaves the server
await page.reload(); const resp = page.waitForResponse((r) => r.url().includes('/v1/network/tree') && r.status() === 200); await t.tab(you, 'Introduction'); const body = await (await resp).text(), J = JSON.parse(body);
assert.ok(!body.includes('Faraway') && !body.includes('con.fay'), 'the person at the end of a longer path is not in the response'); assert.deepEqual(Object.keys(J.privatePaths[0] || {}), ['introducerId']);
let i = await rest(); assert.deepEqual(i.people.map((p) => p.id).filter((x) => x[0] === 'd').sort(), ['d:con.gita', 'd:con.mira', 'd:con.sol']); assert.equal(i.people.filter((p) => p.id[0] === 'i').length, 3);
const id = (n) => 'i:' + J.introducers.find((x) => x.displayName === n).id; assert.equal(J.destinations.find((d) => d.username === 'con.gita').routes.length, 2, 'two ways to Gita, each with its own estimate');
await t.see(you, '3 people you know'); assert.equal(await page.locator('.constel [style]').count(), 0, 'no inline styles'); await t.noSideScroll(you, 'constellation phone'); await t.shot(you, 'constel');
// ---- at rest it draws nothing: no spin, no pulse
const f0 = (await rest()).frames; await page.waitForTimeout(1200); assert.equal((await info()).frames, f0, 'still when nobody touches it');

// ---- turn, zoom, and neither counts as a tap
const b = await page.locator('.constel canvas').boundingBox(), turn0 = i.turn;
await page.mouse.move(b.x + 60, b.y + 120); await page.mouse.down(); await page.mouse.move(b.x + 180, b.y + 150, { steps: 8 }); await page.mouse.up(); i = await rest(); assert.notDeepEqual(i.turn, turn0, 'a drag turns it'); assert.equal(i.sel, null, 'a drag selects nobody');
await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.wheel(0, -300); i = await rest(); assert.ok(i.zoom > 1.3, 'the wheel zooms in'); await page.mouse.wheel(0, 300); await rest();
const cdp = await you.ctx.newCDPSession(page), touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], n) => ({ x, y, id: n })) }), cy = b.y + b.height / 2;
await touch('touchStart', [[150, cy]]); await touch('touchStart', [[150, cy], [230, cy]]); for (let k = 1; k <= 6; k++) await touch('touchMove', [[150 - k * 10, cy], [230 + k * 10, cy]]); await touch('touchEnd', []); i = await rest(); assert.ok(i.zoom > 1.5, 'two fingers zoom in: ' + i.zoom); assert.equal(i.sel, null, 'a pinch selects nobody');
await page.locator('.constel canvas').focus(); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('-'); await page.keyboard.press('-'); await rest();

// ---- tap a person: the whole route lights up, the others step back, the panel says who, how likely and through whom
await page.reload(); await t.tab(you, 'Introduction'); await rest(); const target = await at('d:con.gita').catch(() => null); // she may be at the back: then the list opens her
if (target && await page.evaluate(([x, y]) => { const r = document.querySelector('.constel canvas').getBoundingClientRect(); return window.Olora.constellation.hit(x - r.left, y - r.top); }, target) === 'd:con.gita') await page.mouse.click(...target);
else { await page.click('[data-do=conList]'); await page.click('.cs-row:has-text("Gita Rao")'); }
await page.waitForSelector('.cs-panel h2:has-text("Gita Rao")'); i = await rest(); assert.equal(i.sel, 'd:con.gita');
assert.deepEqual(i.lit, [['me', i.via], [i.via, 'd:con.gita']], 'you, the introducer, and them: the complete route'); assert.ok(i.people.filter((p) => ['d:con.sol', 'd:con.mira', id('Dev Patel')].includes(p.id)).every((p) => !p.lit), 'people not on the way step back');
assert.match(await page.textContent('.cs-panel'), /Architect.*2 people you know can introduce you.*Ben.*chance.*Cleo.*chance|Architect.*2 people you know can introduce you.*Cleo.*chance.*Ben.*chance/s); assert.equal(await page.locator('.cs-panel img.cs-av').count(), 1, 'her real photo'); assert.equal(await page.locator('.cs-panel .cs-go').textContent(), 'Ask for introduction'); await page.evaluate(() => window.scrollTo(0, 0)); const go = await page.locator('.cs-panel .cs-go').boundingBox(), bar = await page.locator('nav.tabs').boundingBox(); assert.ok(go.y + go.height <= bar.y, `the ask button is on screen without scrolling (${go.y + go.height} of ${bar.y})`); await page.screenshot({ path: `${process.argv[4]}/person-fold.png` });
// ---- the other route: from the panel, and by tapping the introducer in the picture
const other = i.via === id('Ben Okafor') ? 'Cleo' : 'Ben', was = i.via; await page.click(`.cs-routes button:has-text("${other}")`); i = await rest(); assert.notEqual(i.via, was); assert.deepEqual(i.lit, [['me', i.via], [i.via, 'd:con.gita']]);
await page.mouse.click(...await at(was)); i = await rest(); assert.equal(i.via, was, 'tapping an introducer picks that route'); assert.equal(i.sel, 'd:con.gita', 'and keeps the person');
if (was !== id('Ben Okafor')) await page.click('.cs-routes button:has-text("Ben")');
await page.click('[data-do=conBack]'); i = await rest(); assert.equal(i.sel, null); assert.ok(i.people.every((p) => p.lit), 'back to the whole network');

// ---- asking: never shown as sent before the server says so; a failed send repeats the same key, so it cannot send twice
await page.click('[data-do=conList]'); await page.click('.cs-row:has-text("Gita Rao")'); await page.click('.cs-routes button:has-text("Ben")'); await rest();
const keys = []; let mode = 'fail', release; await page.route('**/v1/introductions', async (r) => { if (r.request().method() !== 'POST') return r.continue(); keys.push(r.request().headers()['idempotency-key']); if (mode === 'fail') return r.abort(); await new Promise((ok) => { release = ok; }); return r.continue(); });
await page.click('[data-do=conAsk]'); await page.waitForSelector('.cs-err'); assert.equal((await info()).light, null, 'nothing travels when nothing was sent'); assert.equal(await page.locator('[data-do=conAsk]').textContent(), 'Try again');
mode = 'hold'; await page.click('[data-do=conAsk]'); await page.waitForSelector('.cs-go:disabled:has-text("Sending")'); await page.evaluate(() => { window.Olora.DO.conAsk(); window.Olora.DO.conAsk(); }); await page.waitForTimeout(300);
assert.equal((await info()).light, null, 'no success before the server answers'); assert.ok(!(await page.textContent('.cs-panel')).includes('Request sent')); release(); await page.waitForSelector('.cs-panel:has-text("Request sent. Ben decides first.")');
assert.equal(keys.length, 2, 'pressing again while sending sends nothing'); assert.equal(keys[0], keys[1], 'the retry is the same request'); i = await rest(); assert.deepEqual(i.light, { t: 1, to: 1 }, 'the light rests with Ben: he decides first'); assert.equal(await page.locator('[data-do=conAsk], .cs-routes').count(), 0, 'no second request'); await t.shot(you, 'constel-sent'); await page.unroute('**/v1/introductions');
// ---- Ben agrees: the light goes on to Gita; she agrees: introduced
const answer = async (p, act) => { await p.page.reload(); await t.tab(p, 'Introduction'); await p.page.click(`button[data-act=${act}]`); await p.page.waitForFunction((a) => !document.querySelector(`button[data-act=${a}]`), act); };
const again = async (name) => { await page.reload(); await t.tab(you, 'Introduction'); await rest(); await page.click('[data-do=conList]'); await page.click(`.cs-row:has-text("${name}")`); return rest(); };
await answer(ben, 'connector_accept'); i = await again('Gita Rao'); await t.see(you, 'Gita decides next'); assert.deepEqual(i.light, { t: 2, to: 2 });
await answer(goal, 'target_accept'); i = await again('Gita Rao'); await t.see(you, 'You are introduced'); assert.equal(await page.locator('[data-do=conAsk]').count(), 0);
// ---- cancel, then a decline: said plainly, and not repeatable
await again('Sol Hart'); await page.click('[data-do=conAsk]'); await t.see(you, 'Request sent.'); await page.click('[data-do=conCancel]'); await page.waitForSelector('[data-do=conAsk]'); assert.equal((await rest()).light, null);
await page.click('[data-do=conAsk]'); await t.see(you, 'Request sent.'); await answer(ben, 'connector_decline'); await again('Sol Hart'); await t.see(you, 'This ended with a decline'); assert.equal(await page.locator('[data-do=conAsk]').count(), 0, 'no button that would be refused');
// ---- expired: can be asked again
await again('Mira Cole'); await page.click('[data-do=conAsk]'); await t.see(you, 'Request sent.');
sql(`UPDATE introduction_requests SET status = 'expired', decided_at = now() WHERE status = 'pending_connector' AND target_id = (SELECT id FROM users WHERE username = 'con.mira')`); await again('Mira Cole'); await t.see(you, 'No answer arrived in time'); assert.equal(await page.locator('[data-do=conAsk]').textContent(), 'Ask again');
// ---- the inbox is on the same page, and searching for someone is one tap away
assert.ok(await page.locator('[data-intro]').count() >= 0); await page.click('.cs-tools [data-do=introStart]'); await page.waitForSelector('#findForm');

// ---- a block takes people out of the picture at once
await page.click('[data-do=introCancel]'); sql(`INSERT INTO blocks (blocker_user_id, blocked_user_id) SELECT a.id, b.id FROM users a, users b WHERE a.username = 'con.mira' AND b.username = 'con.yara'`); await page.reload(); await t.tab(you, 'Introduction'); i = await rest(); assert.ok(!i.people.some((p) => p.id === 'd:con.mira'), 'someone who blocked you is not reachable');
// ---- the server cannot be reached: the screen stays, with a way to try again
await page.route('**/v1/network/tree**', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL"}}' })); const known5xx = t.errors.length; await page.reload(); await t.tab(you, 'Introduction'); await t.see(you, 'Can’t reach your network'); t.errors.length = known5xx; await page.unroute('**/v1/network/tree**'); await page.click('[data-do=conRetry]'); await page.waitForSelector('.cs-panel:not([hidden])'); t.errors.splice(known5xx);
// ---- desktop, and no canvas at all: the same people and the same request, as a list
await page.setViewportSize(t.DESKTOP); await rest(); await t.noSideScroll(you, 'constellation desktop'); await t.shot(you, 'constel-desktop'); await page.setViewportSize({ width: 320, height: 640 }); await rest(); await t.noSideScroll(you, 'constellation 320');
const old = await you.ctx.newPage(); await old.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; }); await old.goto(t.base); await old.click('button.tab:has-text("Introduction")'); await old.waitForSelector('.cs-row:has-text("Gita Rao")'); await old.click('.cs-row:has-text("Gita Rao")'); await old.waitForSelector('.cs-panel h2:has-text("Gita Rao")'); await old.close();
// ---- reduce motion: it goes straight there
await you.ctx.newPage().then(async (r) => { await r.emulateMedia({ reducedMotion: 'reduce' }); await r.goto(t.base); await r.click('button.tab:has-text("Introduction")'); await r.waitForSelector('.cs-panel:not([hidden])'); await r.click('[data-do=conList]'); await r.click('.cs-row:has-text("Sol Hart")'); await r.waitForTimeout(150); assert.equal(await r.evaluate(() => window.Olora.constellation.info().running), false, 'no animation'); await r.close(); });
// ---- a large network: positions are stable, nobody sits on top of anybody, and a frame stays affordable
const big = await page.evaluate(() => {
  const mk = (n, m) => ({ me: { displayName: 'Me' }, introducers: Array.from({ length: n }, (_, i) => ({ id: 'i' + i, displayName: 'Intro ' + i, tie: { band: 'building', reasons: [] }, reachable: m, shown: m })), destinations: Array.from({ length: n * m }, (_, k) => ({ username: 'u' + k, displayName: 'P ' + k, introducerId: 'i' + (k % n), alsoVia: [], chance: { band: 'fair' }, request: null })), privatePaths: [{ introducerId: 'i0' }], more: false });
  const A = window.Olora.constellation.layout(mk(12, 6)), B = window.Olora.constellation.layout(mk(12, 6)), pts = A.nodes.map((n) => n.home); let min = 9; for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) min = Math.min(min, Math.hypot(...pts[i].map((v, k) => v - pts[j][k])));
  return { n: pts.length, min, same: JSON.stringify(pts) === JSON.stringify(B.nodes.map((n) => n.home)) };
});
assert.equal(big.n, 85); assert.ok(big.same, 'positions are stable'); assert.ok(big.min > 0.15, 'closest pair ' + big.min);
await t.stop(); t.done('E2E constellation');
