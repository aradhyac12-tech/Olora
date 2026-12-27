// Browser e2e: choosing admins and reviewers in the app; what stays on screen while the server is asleep; and buttons that must not come late.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';
import { audit } from './audit.mjs';
await t.start(); const a = await t.person('wakeann'), b = await t.person('wakebob'), A = a.page, B = b.page;
await t.register(a, 'Ann Awake', 'ann.awake'); await t.register(b, 'Bob Awake', 'bob.awake'); await t.requestConnection(a, b); await t.tab(b, 'Connections'); await B.click('button[data-do=confirm]'); await B.waitForSelector('text=Connected');

// ---- photos on the Home cards, as in the phone app, where the API lives at another address: the photo comes from there, and one that cannot be loaded becomes the letter
{ const c = await t.person('wakecat'); await t.register(c, 'Cat Camera', 'cat.camera'); const key = 'k'.repeat(43), png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'); let there = true;
  await A.route('https://api.example.test/**', (r) => (there ? r.fulfill({ contentType: 'image/png', body: png }) : r.fulfill({ status: 404, body: '' })));
  await A.route('**/v1/discover/people', async (r) => { const x = await r.fetch(), j = await x.json(); for (const p of [...(j.result.people || []), ...(j.result.discoverable || [])]) p.avatarUrl = '/v1/avatars/' + key; r.fulfill({ response: x, json: j }); });
  await A.reload(); await t.tab(a, 'Home'); await A.waitForSelector('.phcard');
  const asApp = () => A.evaluate(() => { const O = window.Olora, cfg = window.APP_CONFIG, was = cfg.apiBase; cfg.apiBase = 'https://api.example.test'; O.render(); cfg.apiBase = was; });
  await asApp(); assert.equal(await A.getAttribute('.phcard img.ph-img', 'src'), 'https://api.example.test/v1/avatars/' + key); // an ordinary redraw in between (the page is still filling in) uses this computer's own address again, where the photo does not exist, and the letter takes its place: then it is drawn as in the app once more
  await A.waitForFunction(() => { const i = document.querySelector('.phcard img.ph-img'), O = window.Olora, cfg = window.APP_CONFIG; if (i && i.src.startsWith('https://api.example.test/')) { i.scrollIntoView({ block: 'center' }); return i.complete && i.naturalWidth > 0; } const was = cfg.apiBase; cfg.apiBase = 'https://api.example.test'; O.render(); cfg.apiBase = was; return false; });
  there = false; await A.evaluate(() => window.Olora.render()); await A.route('**/v1/avatars/**', (r) => r.fulfill({ status: 404, body: '' })); await A.reload(); await t.tab(a, 'Home'); await A.waitForSelector('.phcard'); await A.evaluate(() => document.querySelector('.phcard').scrollIntoView({ block: 'center' })); await A.waitForSelector('.phcard .ph-init'); assert.equal(await A.locator('.phcard img').count(), 0, 'never a broken picture'); await t.shot(a, 'photo-missing');
  await A.unroute('**/v1/avatars/**'); await A.route('**/v1/avatars/**', (r) => r.fulfill({ contentType: 'image/png', body: png })); await A.waitForSelector('.phcard img.ph-img', { timeout: 12000 }); // tried once more by itself
  await A.unroute('**/v1/avatars/**'); await A.unroute('**/v1/discover/people'); for (let i = t.errors.length - 1; i >= 0; i--) if (/404|avatars/.test(String(t.errors[i]))) t.errors.splice(i, 1); await A.reload(); await A.waitForSelector('.tabs'); }

// ---- access: only an administrator sees it, asks once more before giving it, and can take it back
execFileSync('node', ['scripts/grant-role.mjs', 'grant', a.email, 'admin'], { stdio: 'pipe', env: process.env }); await A.reload(); await A.waitForSelector('.tabs');
await A.evaluate(() => window.Olora.go('staff', 'members')); await A.click('button[data-do=openMember]:has-text("Bob Awake")'); await t.see(a, 'Looks at documents and live pictures'); assert.deepEqual(await A.evaluate(audit, true), [], 'access'); await t.shot(a, 'access');
await A.click('button[data-do=memberRole][data-k=identity_reviewer]'); await t.see(a, 'Choose someone you trust'); await t.shot(a, 'access-ask'); await t.yes(a); await t.see(a, 'Bob Awake is now a reviewer'); await A.waitForSelector('button[data-do=memberRole][data-k=identity_reviewer]:has-text("Remove")');
await B.reload(); await t.tab(b, 'Profile'); await B.waitForSelector('.admin-entry'); await B.click('.admin-entry button'); await B.waitForSelector('button[data-k=checks]'); assert.equal(await B.locator('button[data-k=members]').count(), 0, 'a reviewer has no member list');
await A.evaluate(() => window.Olora.go('staff', 'members')); await A.click('button[data-do=memberFilter][data-k=staff]'); await A.waitForSelector('.members .rowlink:has-text("Reviewer")'); await t.shot(a, 'access-list'); await A.evaluate(() => window.Olora.go('staff', 'members')); await A.click('button[data-do=openMember]:has-text("Ann Awake")'); await t.see(a, 'Only another administrator can change that'); assert.equal(await A.locator('button[data-do=memberRole]').count(), 0);

// ---- everything seen once, then the server falls asleep and the app is opened again
for (const k of ['Home', 'Connections', 'Introduction', 'Profile']) { await t.tab(a, k); await A.waitForTimeout(700); } await A.waitForFunction(() => { const s = window.Olora.state; return ['trust', 'checks', 'finding', 'security', 'notifprefs', 'uniMine', 'mydisc'].every((k) => s.load[k] === 'ok'); }, null, { timeout: 20000 });
let asleep = true; await A.route(/\/(v1|healthz)/, async (r) => { while (asleep) await new Promise((k) => setTimeout(k, 100)); r.continue().catch(() => {}); });
const open = async () => { await A.reload({ waitUntil: 'commit' }); await A.waitForFunction(() => window.__oloraReady === true && document.querySelector('nav.tabs')); }, tab = async (k) => { await A.click(`nav.tabs [data-k=${k}]`); await A.waitForTimeout(500); }, drawn = (sel) => A.evaluate((x) => { const e = document.querySelector(x); return !!e && e.getBoundingClientRect().height > 80; }, sel);
await open(); assert.ok(await drawn('.thread')); await t.see(a, 'You have one confirmed connection'); await t.shot(a, 'asleep-home'); await tab('connections'); assert.ok(await drawn('canvas.orb3d')); assert.ok(await A.locator('button:has-text("Manage")').count());
await tab('introductions'); assert.ok(await drawn('.constel canvas')); { const p = await A.evaluate(() => window.Olora.constellation.info().people.map((x) => x.id)); assert.ok(p.length >= 2 && p.every((x) => !x.startsWith('d:')), 'you and the people you know'); assert.equal(await A.evaluate(() => JSON.parse(localStorage.getItem('olora.warm')).data.tree.destinations.length), 0, 'nobody else is stored on the phone'); } await t.shot(a, 'asleep-intro');
await tab('profile'); assert.ok(await A.locator('.admin-entry').count(), 'the Admin button is there at once');
// screens that used to be empty until the answer came
for (const [go, sel] of [["staff", 'button[data-do=staffSection][data-k=members]'], ['trust', '.v-row'], ['finding', 'button:has-text("Find people near me"), [data-do]:has-text("Allow")'], ['settings', '#themeSelect']]) { await A.evaluate((k) => window.Olora.go(k), go); await A.waitForTimeout(300); assert.ok(await A.locator(sel).count(), `${go} opens with its buttons`); }
await t.shot(a, 'asleep-settings');
// ---- nothing saved on this phone yet: the pictures are there all the same
// cleared as the next launch begins, so that nothing the open page still writes can bring it back
await A.addInitScript(() => { localStorage.removeItem('olora.cache'); localStorage.removeItem('olora.warm'); }); await open(); await tab('home'); assert.ok(await drawn('.thread')); await t.see(a, 'Connecting to Olora'); await t.shot(a, 'asleep-first-home'); await tab('connections'); assert.ok(await drawn('canvas.orb3d')); await t.shot(a, 'asleep-first-orb'); await tab('introductions'); assert.ok(await drawn('.constel canvas')); assert.deepEqual(await A.evaluate(audit, true), [], 'asleep'); await A.waitForTimeout(6500); await t.see(a, 'Olora is waking up'); await t.shot(a, 'asleep-first-intro');
// ---- it wakes: everything fills in by itself
asleep = false; await A.waitForSelector('.view-shell:not([data-loading])', { timeout: 20000 }); await tab('home'); await t.see(a, 'You have one confirmed connection'); await tab('connections'); await A.waitForSelector('button:has-text("Manage")');
// ---- a quiet request that is overtaken by a newer one must not keep the newer answer off the screen
{ let hold = true, n = 0; await A.route('**/v1/trust', async (r) => { n++; const mine = n; const x = await r.fetch(), j = await x.json(); if (mine === 1) while (hold) await new Promise((k) => setTimeout(k, 50)); else j.trust.contact.email = 'fresh.answer@example.test', j.trust.contact.verified = false, j.trust.contact.deliveryAvailable = true; await r.fulfill({ response: x, json: j }).catch(() => {}); });
  await A.reload(); await A.waitForSelector('.tabs'); await A.waitForFunction(() => window.Olora.state.load.trust === 'loading', null, { timeout: 15000 }); // the quiet one is under way
  await A.evaluate(() => { const O = window.Olora; O.stale('trust'); O.openPlace('verification'); }); await A.waitForSelector('text=fresh.answer@example.test'); hold = false; await A.unroute('**/v1/trust'); }
// ---- access taken back ends at once
await A.evaluate(() => window.Olora.go('staff', 'members')); await A.click('button[data-do=openMember]:has-text("Bob Awake")'); await A.click('button[data-do=memberRole][data-k=identity_reviewer]'); await t.yes(a); await t.see(a, 'Access removed'); assert.equal(await B.evaluate(() => window.Olora.call('GET', '/v1/review/checks').then(() => 'open', (e) => e.status)), 404);
for (let i = t.errors.length - 1; i >= 0; i--) if (/404/.test(String(t.errors[i]))) t.errors.splice(i, 1); // the refusal just above
assert.deepEqual(t.errors, []); console.log('wake e2e: PASSED'); await t.stop(); process.exit(0);
