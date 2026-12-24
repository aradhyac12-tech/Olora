// Browser e2e: photo, age and identity checks, with the REAL face models behind the server. The camera is a stand-in that shows a computed head of a real portrait and follows the instructions on the screen.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';
import { audit } from './audit.mjs';
import { FaceEngine } from '../../src/vision/faces.ts';
import { encode, load, view } from '../support/turnFace.ts';

const root = new URL('../../', import.meta.url), M = (n) => readFileSync(new URL(`models/${n}`, root)), fx = (n) => readFileSync(new URL(`tests/fixtures/${n}`, root));
const engine = await FaceEngine.load(M('face_detection_yunet_2023mar_320.onnx'), M('face_recognition_sface_2021dec_int8.onnx'));
const MOVES = { straight: {}, left: { yaw: 35 }, right: { yaw: -35 }, closer: { zoom: 1.5 } };
async function camera(file, flat = false) { const p = load(fx(file)), f = (await engine.detect(p))[0], o = {}; for (const [k, v] of Object.entries(MOVES)) o[k] = 'data:image/jpeg;base64,' + encode(view(p, f, { ...v, flat })).toString('base64'); return o; }
const A = await camera('face-a.jpg'), FLAT = await camera('face-a.jpg', true), B = await camera('face-b.jpg'), photoA = encode(view(load(fx('face-a.jpg')), (await engine.detect(load(fx('face-a.jpg'))))[0], { w: 360, h: 360 }), 80).toString('base64');
await t.start();
const wear = (p, pics) => p.page.evaluate(async (list) => {
  const img = {}; for (const k of Object.keys(list)) { const i = new Image(); i.src = list[k]; await i.decode(); img[k] = i; } window.__cam = img;
  if (window.__camOn) return; window.__camOn = true; const c = document.createElement('canvas'); c.width = 480; c.height = 640; const x = c.getContext('2d');
  const says = () => { const s = (document.querySelector('.ck-say') || {}).textContent || ''; if (/phone to your right/.test(s)) return 'left'; if (/phone to your left/.test(s)) return 'right'; return /left/.test(s) ? 'left' : /right/.test(s) ? 'right' : /closer/.test(s) ? 'closer' : 'straight'; };
  setInterval(() => { x.drawImage(window.__cam[says()], 0, 0); for (let i = 0; i < 12; i++) { x.fillStyle = `hsl(${Math.random() * 360} 90% 50%)`; x.fillRect(i * 16, 0, 16, 8); } }, 60); // like a sensor, no two pictures are the same file
  navigator.mediaDevices.getUserMedia = async () => c.captureStream(20);
}, pics);
const p = await t.person('checkann'), page = p.page; await t.register(p, 'Ann Face', 'ann.face'); await page.request.get(`${t.base}/__test/seeing?on=1`);
const audited = async (what) => assert.deepEqual(await page.evaluate(audit, true), [], what);

// ---- five lines, one state and one action each; nothing to compare without a photo
await t.trust(p); await page.waitForSelector('.v-row[data-v=photo]'); assert.deepEqual(await page.locator('.v-row').evaluateAll((l) => l.map((x) => x.getAttribute('data-v'))), ['email', 'live', 'photo', 'age', 'identity']); await audited('trust center'); await t.shot(p, 'checks-trust');
const open = async (k) => { await page.evaluate(() => { window.Olora.state.sub = null; window.Olora.stale('checks'); window.Olora.render(); }); await t.trust(p); await page.waitForSelector(`.v-head[data-k=${k}]`); if (await page.locator(`.v-head[data-k=${k}][aria-expanded=false]`).count()) await page.click(`.v-head[data-k=${k}]`); await page.click(`.v-row[data-v=${k}] button[data-do=checkOpen]`); };
await t.see(p, 'Your account works without one');
// ---- no profile photo, and the phone moves instead of the head: a live person all the same
const run = async (more) => { await page.check('#ckYes'); if (more) await page.check('#ckPhone'); await page.click('button[data-do=ckStart]'); await page.waitForSelector('.ck-cam'); };
await open('live'); await wear(p, A); await t.see(p, 'You have no profile photo, and you do not need one'); await run(true); await t.see(p, 'Hold the phone straight'); await page.waitForSelector('h2:has-text("Live person confirmed")', { timeout: 90000 }); await t.see(p, 'No photo'); await t.shot(p, 'checks-live'); await page.click('button[data-do=ckDone]'); await page.waitForSelector('.v-row.ok[data-v=live]'); assert.equal(await page.locator('.v-row.ok[data-v=photo]').count(), 0);
await page.evaluate((image) => window.Olora.call('PUT', '/v1/profile/photo', { image }).then((j) => { window.Olora.state.profile = j.profile; }), photoA);
await open('photo'); await wear(p, FLAT); await page.click('button[data-do=ckStart]'); await t.see(p, 'I agree to this check'); assert.equal(await page.locator('#ckVideo').count(), 0, 'no camera without consent'); await audited('photo intro'); await t.shot(p, 'checks-photo-intro');

// ---- a printed photograph held up to the camera
await run(); await page.waitForSelector('.ck-say:has-text("Turn your head"), .ck-say:has-text("Move closer")', { timeout: 20000 }); await audited('camera'); await t.shot(p, 'checks-camera');
await page.waitForSelector('h2:has-text("photo not matched")', { timeout: 90000 }); await t.see(p, 'We could not see one of the movements'); await audited('result'); await t.shot(p, 'checks-photo-no');
// ---- the wrong person, then the right one
await page.click('button[data-do=ckAgain]'); await wear(p, B); await run(); await page.waitForSelector('text=did not match your profile photo', { timeout: 90000 }); await page.waitForSelector('button[data-do=ckAsk]');
await page.click('button[data-do=ckAgain]'); await wear(p, A); await run(); await page.waitForSelector('h2:has-text("All confirmed")', { timeout: 90000 }); await t.shot(p, 'checks-photo-yes');
await page.click('button[data-do=ckDone]'); await page.waitForSelector('.v-row.ok[data-v=photo]');

// ---- identity: a document picture, the live pictures, and a reviewer who decides
await open('identity'); await page.fill('#ckName', 'Ann Face'); await page.setInputFiles('#ck-front', { name: 'passport.jpg', mimeType: 'image/jpeg', buffer: encode(view(load(fx('face-a.jpg')), (await engine.detect(load(fx('face-a.jpg'))))[0], { w: 1100, h: 780, zoom: 0.4 }), 88) });
await page.waitForSelector('.ck-shot img'); assert.equal(await page.inputValue('#ckName'), 'Ann Face', 'typing is kept'); await audited('document'); await t.shot(p, 'checks-document');
await page.check('#ckYes'); await page.click('button[data-do=ckSend]'); await page.waitForSelector('.ck-cam'); await page.waitForSelector('h2:has-text("Waiting for a reviewer")', { timeout: 120000 }); await page.click('button[data-do=ckDone]'); await page.waitForSelector('.v-row[data-v=identity] .pill:has-text("In review")'); assert.equal(await page.locator('.v-row.ok[data-v=identity]').count(), 0);
const r = await t.person('checkrita'), R = r.page; await t.register(r, 'Rita Review', 'rita.review'); execFileSync('node', ['scripts/grant-role.mjs', 'grant', r.email, 'identity_reviewer'], { stdio: 'pipe', env: process.env }); await R.reload(); await R.waitForSelector('.tabs'); await R.evaluate(() => window.Olora.openPlace('reviews'));
await R.click('button[data-do=ckOpen]'); await R.waitForSelector('.ck-ev img'); assert.equal(await R.locator('.ck-ev').count(), 2); assert.ok(await R.locator('.ck-ev img').evaluateAll((l) => l.every((i) => i.complete && i.naturalWidth > 100)), 'the reviewer sees the pictures'); assert.deepEqual(await R.evaluate(audit, true), [], 'case'); await t.shot(r, 'checks-review');
await R.check('#ck-document_photo_reviewed'); await R.check('#ck-selfie_matches_document'); await R.check('#ck-identity'); await R.fill('#ck-b', '1990-01-15'); await R.click('#ckDecide button[type=submit]'); await R.waitForSelector('text=No checks are waiting.');
await page.evaluate(() => { window.Olora.stale('checks'); window.Olora.staleLike('trust'); window.Olora.render(); }); await page.waitForSelector('.v-row.ok[data-v=age]'); await page.waitForSelector('.v-row.ok[data-v=identity]'); await t.shot(p, 'checks-done');
// ---- what another member sees: the results, nothing else
const seen = await R.evaluate(() => window.Olora.call('POST', '/v1/discovery/profile', { username: 'ann.face' })); const text = JSON.stringify(seen); assert.ok(text.includes('Live person confirmed') && text.includes('Profile photo matched') && text.includes('Age checked')); assert.ok(!/1990|passport/i.test(text));
// ---- a new photo ends the photo check, and only that one
await page.evaluate((image) => window.Olora.call('PUT', '/v1/profile/photo', { image }), encode(view(load(fx('face-b.jpg')), (await engine.detect(load(fx('face-b.jpg'))))[0], { w: 360, h: 360 }), 80).toString('base64')); await page.evaluate(() => { window.Olora.stale('checks'); window.Olora.render(); }); await page.waitForSelector('.v-row[data-v=photo] .pill:has-text("Needs renewing")'); assert.equal(await page.locator('.v-row.ok[data-v=live]').count(), 1); assert.equal(await page.locator('.v-row.ok[data-v=age]').count(), 1);
await page.request.get(`${t.base}/__test/seeing?on=0`);
assert.deepEqual(t.errors, []); console.log('checks e2e: ok'); await t.stop(); process.exit(0);
