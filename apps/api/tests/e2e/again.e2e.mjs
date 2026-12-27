// Browser e2e: the live pictures passed, but the document needs one better photo. The way someone goes on from there, in the installed app and on the website.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import * as t from './support.mjs';
import { audit } from './audit.mjs';
import { FaceEngine } from '../../src/vision/faces.ts';
import { encode, load, view } from '../support/turnFace.ts';

const root = new URL('../../', import.meta.url), M = (n) => readFileSync(new URL(`models/${n}`, root)), fx = (n) => readFileSync(new URL(`tests/fixtures/${n}`, root));
const engine = await FaceEngine.load(M('face_detection_yunet_2023mar_320.onnx'), M('face_recognition_sface_2021dec_int8.onnx')), p0 = load(fx('face-a.jpg')), f0 = (await engine.detect(p0))[0];
const pics = {}; for (const [k, v] of Object.entries({ straight: {}, left: { yaw: 35 }, right: { yaw: -35 }, closer: { zoom: 1.5 } })) pics[k] = 'data:image/jpeg;base64,' + encode(view(p0, f0, v)).toString('base64');
const good = fx('specimen.jpg'), size = await sharp(good).metadata(), noLines = await sharp(good).composite([{ input: { create: { width: size.width, height: 150, channels: 3, background: '#dfe5ea' } }, left: 0, top: size.height - 160 }]).jpeg({ quality: 92 }).toBuffer();
await t.start(); const p = await t.person('againomar'), page = p.page, broken = []; page.on('console', (m) => { if (/screen failed/.test(m.text())) broken.push(m.text()); });
await t.register(p, 'Ann Member', 'omar.again'); await page.request.get(`${t.base}/__test/seeing?on=1`);
await page.evaluate(async (list) => {
  const img = {}; for (const k of Object.keys(list)) { const i = new Image(); i.src = list[k]; await i.decode(); img[k] = i; } const c = document.createElement('canvas'); c.width = 480; c.height = 640; const x = c.getContext('2d');
  const says = () => { const s = (document.querySelector('.ck-say') || {}).textContent || ''; return /left/.test(s) ? 'left' : /right/.test(s) ? 'right' : /closer/.test(s) ? 'closer' : 'straight'; };
  setInterval(() => { x.drawImage(img[says()], 0, 0); for (let i = 0; i < 12; i++) { x.fillStyle = `hsl(${Math.random() * 360} 90% 50%)`; x.fillRect(i * 16, 0, 16, 8); } }, 60); navigator.mediaDevices.getUserMedia = async () => c.captureStream(20);
}, pics);
const app = (data) => page.evaluate((d) => { window.Olora.cap = () => ({ OloraGallery: { pick: async () => ({ data: d, smaller: false }), openSettings: async () => {} }, OloraChip: { status: async () => ({ state: 'ready' }), addListener() {}, stop: async () => {} } }); window.Olora.render(); }, data.toString('base64'));
await t.trust(p); await page.click('.v-start button[data-do=checkOpen]'); await page.waitForSelector('#ckLand'); await page.selectOption('#ckLand', 'KG'); await page.selectOption('#ckType', 'passport'); await page.check('#ckYes'); await page.fill('#ckName', 'Ann Member'); await app(noLines);
await page.click('button[data-do=ckGallery]'); await page.waitForSelector('.ck-shot img'); await page.click('button[data-do=ckSend]'); await page.click('button[data-do=ckReady]'); await page.waitForSelector('h2:has-text("One more picture")', { timeout: 150000 }); await t.see(p, 'The printed lines could not be read'); await t.see(p, 'do not need to show your face again'); assert.deepEqual(await page.evaluate(audit, true), [], 'one more picture'); await t.shot(p, 'again-ask');
await app(good); await page.click('button[data-do=ckGallery]'); await page.waitForSelector('.ck-shot img'); assert.deepEqual(broken, []); await page.click('button[data-do=ckTurn]'); await page.waitForTimeout(1500); await page.click('button[data-do=ckSwap]'); await page.click('button[data-do=ckGallery]'); await page.waitForSelector('button[data-do=ckTurn]'); await t.shot(p, 'again-photo');
await page.click('button[data-do=ckSendAgain]'); await page.waitForSelector('h2:has-text("A person will look at it")', { timeout: 90000 }); await t.see(p, 'Read the chip'); await t.shot(p, 'again-done');
assert.deepEqual(broken, []); await page.request.get(`${t.base}/__test/seeing?on=0`); assert.deepEqual(t.errors, []); console.log('again e2e: PASSED'); await t.stop(); process.exit(0);
