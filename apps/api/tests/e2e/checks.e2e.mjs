// Browser e2e: photo, age and identity checks, with the REAL face models behind the server. The camera is a stand-in that shows a computed head of a real portrait and follows the instructions on the screen.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as t from './support.mjs';
import { audit } from './audit.mjs';
import { FaceEngine } from '../../src/vision/faces.ts';
import { encode, load, view } from '../support/turnFace.ts';
import { Country, lines, passport } from '../support/chipMaker.ts';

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
// The document camera on any phone: it takes the picture by itself, then three while the document is tilted.
await page.evaluate(async (src) => {
  const i = new Image(); i.src = src; await i.decode(); const face = navigator.mediaDevices.getUserMedia, c = document.createElement('canvas'); c.width = 1500; c.height = 1100; const x = c.getContext('2d'); let n = 0;
  setInterval(() => { x.fillStyle = '#555'; x.fillRect(0, 0, 1500, 1100); x.drawImage(i, 40, 70, 1420, 960); x.fillStyle = `rgb(${n++ % 255},90,90)`; x.fillRect(0, 0, 30, 30); }, 100);
  navigator.mediaDevices.getUserMedia = (o) => (o.video.facingMode && o.video.facingMode.ideal === 'environment' ? Promise.resolve(c.captureStream(10)) : face(o));
}, 'data:image/jpeg;base64,' + fx('specimen.jpg').toString('base64'));
await open('identity'); await page.fill('#ckName', 'Ann Member'); await page.click('button[data-do=ckDocCam]'); await page.waitForSelector('#ckHint'); await audited('document camera'); await t.shot(p, 'checks-doc-camera');
await page.waitForSelector('text=Now tilt the document slowly', { timeout: 20000 }); await t.shot(p, 'checks-doc-tilt'); await page.waitForSelector('.ck-shot img', { timeout: 20000 }); assert.equal(await page.inputValue('#ckName'), 'Ann Member', 'typing is kept'); await audited('document'); await t.shot(p, 'checks-document');
await page.check('#ckYes'); await page.click('button[data-do=ckSend]'); await page.waitForSelector('.ck-oval'); await page.waitForSelector('h2:has-text("Waiting for a reviewer")', { timeout: 150000 }); await audited('waiting');
// ---- the passport chip: a browser says honestly that it cannot; the Android app reads it (the phone part is a stand-in here, the chip was made by OpenSSL)
await page.click('summary:has-text("read the passport chip")'); await t.see(p, 'a browser cannot read it'); const ut = new Country('UT'), made = passport(ut, ut.signer(), lines('UTO'), fx('face-a.jpg'), 'ec'), b64 = (b) => b.toString('base64');
await page.exposeFunction('__chip', (o) => { assert.deepEqual([o.number, o.dob, o.expiry], ['AC1234567', '900115', '340101'], 'the key comes from the page that was read'); return { sod: b64(made.sod), dg1: b64(made.dg1), dg2: b64(made.dg2), dg15: b64(made.dg15), answer: b64(made.signs(Buffer.from(o.challenge, 'hex'))) }; });
await page.evaluate(() => { let hear = null, tries = 0; window.__cap = window.Olora.cap; window.Olora.cap = () => ({ OloraChip: { status: async () => ({ state: 'ready' }), addListener: (n, f) => { hear = f; }, stop: async () => {}, read: async (o) => { await new Promise((r) => setTimeout(r, 700)); hear({ state: 'found', done: 0 }); await new Promise((r) => setTimeout(r, 500)); hear({ state: 'reading', done: 60 }); if (!tries++) throw { code: 'moved' }; return window.__chip(o); } } }); window.Olora.render(); });
await t.see(p, 'It is the strongest proof'); await t.shot(p, 'checks-chip-offer'); await page.click('button[data-do=ckChip]'); await t.see(p, 'Place the phone on the passport'); await t.shot(p, 'checks-chip-hold'); await t.see(p, 'Reading, do not move'); await t.see(p, 'The passport moved'); await audited('chip form'); await t.shot(p, 'checks-chip-form');
await page.fill('#ckNo', 'ac 1234567'); await page.fill('#ckBorn', '1990-01-15'); await page.fill('#ckEnds', '2034-01-01'); await page.click('button[data-do=ckChipGo]'); await page.waitForSelector('text=Olora cannot check it yet', { timeout: 30000 }); ut.done(); await page.evaluate(() => { window.Olora.cap = window.__cap; });
await page.click('button[data-do=ckDone]'); await page.waitForSelector('.v-row[data-v=identity] .pill:has-text("In review")'); assert.equal(await page.locator('.v-row.ok[data-v=identity]').count(), 0);
const r = await t.person('checkrita'), R = r.page; await t.register(r, 'Rita Review', 'rita.review'); execFileSync('node', ['scripts/grant-role.mjs', 'grant', r.email, 'identity_reviewer'], { stdio: 'pipe', env: process.env }); await R.reload(); await R.waitForSelector('.tabs'); await R.evaluate(() => window.Olora.openPlace('reviews'));
await R.click('button[data-do=ckOpen]'); await R.waitForSelector('.ck-ev img'); assert.equal(await R.locator('.ck-ev').count(), 5); await t.see(r, 'No certificate list loaded'); await t.see(r, 'number ✓, surname ✓, birth date ✓, expiry ✓'); await R.click('.ck-zoom[data-k=document]'); await R.waitForSelector('.ck-ev.big'); await t.shot(r, 'checks-review-zoom'); await R.click('.ck-zoom[data-k=document]'); await R.click('summary:has-text("What to look for")'); assert.ok(await R.locator('.ck-ev img').evaluateAll((l) => l.every((i) => i.complete && i.naturalWidth > 100)), 'the reviewer sees the pictures'); assert.deepEqual(await R.evaluate(audit, true), [], 'case'); await t.shot(r, 'checks-review');
await R.check('#ck-document_photo_reviewed'); await R.check('#ck-selfie_matches_document'); await R.check('#ck-identity'); await R.fill('#ck-b', '1990-01-15'); await R.click('#ckDecide button[type=submit]'); await R.waitForSelector('text=No checks are waiting.');
await page.evaluate(() => { window.Olora.stale('checks'); window.Olora.staleLike('trust'); window.Olora.render(); }); await page.waitForSelector('.v-row.ok[data-v=age]'); await page.waitForSelector('.v-row.ok[data-v=identity]'); await t.shot(p, 'checks-done');
// ---- what another member sees: the results, nothing else
const seen = await R.evaluate(() => window.Olora.call('POST', '/v1/discovery/profile', { username: 'ann.face' })); const text = JSON.stringify(seen); assert.ok(text.includes('Live person confirmed') && text.includes('Profile photo matched') && text.includes('Age checked')); assert.ok(!/1990|passport/i.test(text));
// ---- a new photo ends the photo check, and only that one
await page.evaluate((image) => window.Olora.call('PUT', '/v1/profile/photo', { image }), encode(view(load(fx('face-b.jpg')), (await engine.detect(load(fx('face-b.jpg'))))[0], { w: 360, h: 360 }), 80).toString('base64')); await page.evaluate(() => { window.Olora.stale('checks'); window.Olora.render(); }); await page.waitForSelector('.v-row[data-v=photo] .pill:has-text("Needs renewing")'); assert.equal(await page.locator('.v-row.ok[data-v=live]').count(), 1); assert.equal(await page.locator('.v-row.ok[data-v=age]').count(), 1);

// ---- stars and a bug report: small sheet, straight to the administrator
const sheet = (k) => page.evaluate((x) => { const e = document.createElement('i'); e.setAttribute('data-k', x); window.Olora.DO.feedback(e); }, k);
await sheet('rate'); await page.waitForSelector('dialog.fb[open]'); await audited('stars'); await page.click('.fb-star[data-star="4"]'); await t.see(p, 'Good'); await page.click('[data-fb=more]'); await page.fill('#fbText', 'Lovely thread'); await t.shot(p, 'feedback-stars'); await page.click('[data-fb=send]'); await page.waitForSelector('dialog.fb', { state: 'detached' });
await sheet('bug'); await page.click('[data-fb=send]'); await t.see(p, 'Write a few words'); await page.fill('#fbText', 'The map <img src=x> stays empty'); await t.shot(p, 'feedback-bug'); await page.click('[data-fb=send]'); await page.waitForSelector('dialog.fb', { state: 'detached' });
execFileSync('node', ['scripts/grant-role.mjs', 'grant', r.email, 'admin'], { stdio: 'pipe', env: process.env }); await R.reload(); await R.waitForSelector('.tabs'); await R.evaluate(() => window.Olora.go('staff', 'feedback')); await t.see(r, '4.0 of 5'); await t.see(r, 'The map <img src=x> stays empty'); await t.see(r, 'Lovely thread'); assert.deepEqual(await R.evaluate(audit, true), [], 'stars and bugs'); await t.shot(r, 'admin-feedback'); await R.click('button[data-do=fbDone]'); await R.waitForSelector('text=No open bug reports.');
await R.evaluate(() => window.Olora.go('staff', 'chips')); await t.see(r, 'No certificates yet'); await t.see(r, 'Update now'); assert.deepEqual(await R.evaluate(audit, true), [], 'passport chips'); await t.shot(r, 'admin-chips');
await page.request.get(`${t.base}/__test/seeing?on=0`);
assert.deepEqual(t.errors, []); console.log('checks e2e: PASSED'); await t.stop(); process.exit(0);
