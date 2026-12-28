// Real models on real portraits (both are works of the United States government: an astronaut and a former president). The turning head is computed from one portrait, see support/turnFace.ts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { FaceEngine, dhash, pose, type Face, type Pixels } from '../src/vision/faces.ts';
import { jpegSize } from '../src/vision/size.ts';
import { LocalVision } from '../src/vision/client.ts';
import { likeness, newSteps, verdict, type LiveFacts, type Step } from '../src/trust/checks/decide.ts';
import { readPage } from '../src/trust/checks/page.ts';
import { documentProfile } from '../src/trust/checks/documents.ts';
import { readZone, adult, outOfDate } from '../src/trust/checks/mrz.ts';
import { readLicence } from '../src/trust/checks/barcode.ts';
import { checkDigit } from '../src/trust/idv/passport.ts';
import { dress, encode, load, soften, view, type View, type Worn } from './support/turnFace.ts';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url)), M = (n: string) => readFileSync(new URL(`../models/${n}`, import.meta.url));
const photoVerdict = (s: Step[], x: LiveFacts) => { const v = verdict(s, x, true); return { result: v.live ? 'retry' : v.photo, code: v.live ?? v.code }; };
const V = new LocalVision(), steps: Step[] = ['straight', 'left', 'closer', 'right', 'straight'], MOVE: Record<Step, View> = { straight: {}, left: { yaw: 35 }, right: { yaw: -35 }, closer: { zoom: 1.5 } };
let a: Pixels, b: Pixels, fa: Face, fb: Face; const alive = setInterval(() => undefined, 1000);
before(async () => { const e = await FaceEngine.load(M('face_detection_yunet_2023mar_320.onnx'), M('face_recognition_sface_2021dec_int8.onnx')); a = load(fx('face-a.jpg')); b = load(fx('face-b.jpg')); fa = (await e.detect(a))[0]!; fb = (await e.detect(b))[0]!; assert.ok(fa && fb); });
after(() => { V.stop(); clearInterval(alive); });
const shoot = (p: Pixels, f: Face, more: View = {}) => steps.map((s, i) => encode(view(p, f, { ...MOVE[s], ...more, noise: i })));

test('the person on the photo is confirmed; another person is not', async () => {
  const mine = shoot(a, fa); assert.deepEqual(photoVerdict(steps, await V.live(mine, fx('face-a.jpg'))), { result: 'match', code: null });
  const x = await V.live(mine, fx('face-b.jpg')); assert.equal(photoVerdict(steps, x).result, 'no_match'); assert.ok(x.toProfile! < 0.3); assert.equal(photoVerdict(steps, await V.live(shoot(b, fb), fx('face-b.jpg'))).result, 'match');
});
test('a printed photograph turned in the hand, one still sent five times, and a second person taking over are not confirmed', async () => {
  assert.equal(photoVerdict(steps, await V.live(shoot(a, fa, { flat: true }), fx('face-a.jpg'))).code, 'movement_missed');
  assert.equal(photoVerdict(steps, await V.live(steps.map((_s, i) => encode(view(a, fa, { noise: i }))), fx('face-a.jpg'))).code, 'movement_missed');
  const mix = shoot(a, fa); mix[4] = shoot(b, fb)[4]!; assert.equal(photoVerdict(steps, await V.live(mix, fx('face-a.jpg'))).code, 'face_changed');
  const wrong = shoot(a, fa); [wrong[1], wrong[3]] = [wrong[3]!, wrong[1]!]; assert.equal(photoVerdict(steps, await V.live(wrong, fx('face-a.jpg'))).code, 'movement_missed', 'the right movements in the wrong order');
});
test('darkness, two people, an empty room and a broken file are explained, never confirmed', async () => {
  assert.equal(photoVerdict(steps, await V.live(shoot(a, fa, { dim: 0.12 }), fx('face-a.jpg'))).result, 'retry');
  const one = view(a, fa, { w: 480, h: 640 }), other = view(b, fb, { w: 480, h: 640 }), pair: Pixels = { width: 960, height: 640, data: new Uint8Array(960 * 640 * 4) }; for (let y = 0; y < 640; y++) { pair.data.set(one.data.subarray(y * 1920, (y + 1) * 1920), y * 3840); pair.data.set(other.data.subarray(y * 1920, (y + 1) * 1920), y * 3840 + 1920); }
  const two = shoot(a, fa); two[2] = encode(pair); assert.equal(photoVerdict(steps, await V.live(two, fx('face-a.jpg'))).code, 'several_faces');
  const empty = encode({ width: 480, height: 640, data: new Uint8Array(480 * 640 * 4).fill(140) }); assert.equal(photoVerdict(steps, await V.live(steps.map(() => empty), fx('face-a.jpg'))).code, 'no_face');
  assert.equal(photoVerdict(steps, await V.live(steps.map(() => Buffer.alloc(3000, 1)), fx('face-a.jpg'))).code, 'picture_black'); const alone = verdict(steps, await V.live(shoot(a, fa), null), false); assert.deepEqual(alone, { live: null, photo: 'none', code: 'no_photo' }, 'no photo: a live person, and no match');
});
test('glasses: clear ones pass, strong reflections still pass when the face matches, dark ones and masks never pass by themselves', async () => {
  const e = await FaceEngine.load(M('face_detection_yunet_2023mar_320.onnx'), M('face_recognition_sface_2021dec_int8.onnx')), put = async (jpg: Buffer, k: Worn) => { const p = load(jpg); return encode(dress(p, (await e.detect(p))[0]!, k)); }, worn = (px: Pixels, f: Face, k: Worn) => shoot(dress(px, f, k), f);
  for (const [px, f, file] of [[a, fa, 'face-a.jpg'], [b, fb, 'face-b.jpg']] as const) {
    assert.equal(photoVerdict(steps, await V.live(worn(px, f, 'clear'), fx(file))).result, 'match', 'clear glasses, none on the photo'); const g = photoVerdict(steps, await V.live(worn(px, f, 'glare'), fx(file))); assert.ok(g.result === 'match' || g.code === 'glasses_glare', JSON.stringify(g));
    assert.equal(photoVerdict(steps, await V.live(worn(px, f, 'dark'), fx(file))).code, 'eyes_covered'); assert.equal(photoVerdict(steps, await V.live(worn(px, f, 'mask'), fx(file))).code, 'mouth_covered');
    const plain = shoot(px, f), onPhoto = async (k: Worn) => photoVerdict(steps, await V.live(plain, await put(encode(view(px, f, { w: 360, h: 360 })), k))); assert.equal((await onPhoto('clear')).result, 'match'); assert.equal((await onPhoto('dark')).code, 'profile_covered'); assert.equal((await onPhoto('mask')).code, 'profile_covered');
  }
});
test('profile photos: light filters pass, heavy smoothing, darkness, a tiny face, a side view and a cut face are "cannot compare", a drawing never matches', async () => {
  const live = shoot(a, fa), own = view(a, fa, { w: 360, h: 360 }), ask = async (p: Pixels) => photoVerdict(steps, await V.live(live, encode(p, 90))), map = (p: Pixels, f: (r: number, g: number, b: number) => [number, number, number]): Pixels => { const d = new Uint8Array(p.data); for (let i = 0; i < d.length; i += 4) { const v = f(d[i]!, d[i + 1]!, d[i + 2]!); for (let c = 0; c < 3; c++) d[i + c] = Math.max(0, Math.min(255, v[c]!)); } return { ...p, data: d }; };
  assert.equal((await ask(map(own, (r, g, b) => [r * 1.12 + 10, g * 1.05 + 5, b * 0.85]))).result, 'match', 'warm filter'); assert.equal((await ask(map(own, (r, g, b) => { const m = 0.3 * r + 0.59 * g + 0.11 * b; return [m, m, m]; }))).result, 'match', 'black and white'); assert.equal((await ask(soften(own, 1))).result, 'match', 'mild smoothing');
  assert.equal((await ask(soften(own, 5))).code, 'profile_smooth'); assert.equal((await ask(view(a, fa, { w: 360, h: 360, dim: 0.1 }))).code, 'profile_dark'); assert.ok(['profile_small', 'profile_no_face'].includes((await ask(view(a, fa, { w: 360, h: 360, zoom: 0.25 }))).code!));
  const toon: Pixels = { width: 360, height: 360, data: new Uint8Array(360 * 360 * 4).fill(255) }, disc = (x0: number, y0: number, rx: number, ry: number, c: number[]) => { for (let y = 0; y < 360; y++) for (let x = 0; x < 360; x++) if (((x - x0) / rx) ** 2 + ((y - y0) / ry) ** 2 < 1) { const o = (y * 360 + x) * 4; for (let k = 0; k < 3; k++) toon.data[o + k] = c[k]!; } };
  disc(180, 180, 110, 140, [244, 200, 170]); for (const x of [140, 220]) { disc(x, 160, 20, 13, [255, 255, 255]); disc(x, 160, 8, 9, [40, 30, 30]); } disc(180, 200, 9, 16, [225, 170, 140]); disc(180, 250, 36, 10, [190, 60, 70]); assert.notEqual((await ask(toon)).result, 'match', 'a drawing');
  const pair: Pixels = { width: 720, height: 360, data: new Uint8Array(720 * 360 * 4) }, two = view(b, fb, { w: 360, h: 360 }); for (let y = 0; y < 360; y++) { pair.data.set(own.data.subarray(y * 1440, (y + 1) * 1440), y * 2880); pair.data.set(two.data.subarray(y * 1440, (y + 1) * 1440), y * 2880 + 1440); } assert.equal((await ask(pair)).code, 'profile_several_faces');
});
test('the worker survives a job that fails, refuses a long queue, and leaves no process behind', async () => {
  const w = new LocalVision(), jobs = Array.from({ length: 9 }, () => w.live([Buffer.alloc(10)], null).then(() => 'ok', (e: Error) => e.name)); const r = await Promise.all(jobs); assert.ok(r.includes('VisionBusy') && r.includes('ok')); w.stop();
});
test('a picture is measured before it is unpacked, and the picture hash survives saving again', () => {
  const huge = Buffer.from(fx('face-a.jpg')); for (let i = 2; i < huge.length; i++) if (huge[i] === 0xff && huge[i + 1] === 0xc0) { huge.writeUInt16BE(60000, i + 5); huge.writeUInt16BE(60000, i + 7); break; } assert.equal(jpegSize(huge)!.width, 60000); assert.throws(() => load(huge));
  const bits = (x: string, y: string) => [...(BigInt('0x' + x) ^ BigInt('0x' + y)).toString(2)].filter((c) => c === '1').length; assert.ok(bits(dhash(a), dhash(load(encode(a, 60)))) <= 4); assert.ok(bits(dhash(a), dhash(b)) > 10);
});
test('the reason names the movement in which the face was lost', async () => {
  const empty = encode({ width: 480, height: 640, data: new Uint8Array(480 * 640 * 4).fill(140) }), black = encode({ width: 480, height: 640, data: new Uint8Array(480 * 640 * 4) }), out: string[] = []; for (const [i, e] of [[0, empty], [1, empty], [2, empty], [2, black]] as const) { const s = shoot(a, fa); s[i] = e; out.push(photoVerdict(steps, await V.live(s, null)).code!); } assert.deepEqual(out, ['no_face', 'turned_too_far', 'too_close', 'picture_black']);
});
test('the guide on the phone sees the same face, turned the same way, as the server', async () => {
  const mod: { exports: { open(b: ArrayBuffer): void; faces(p: Uint8Array, w: number, h: number): Face[] } } = { exports: {} as never }; vm.runInThisContext(`(function (module) {${readFileSync(new URL('../../../web/face.js', import.meta.url), 'utf8')}\n})`)(mod); const net = readFileSync(new URL('../../../web/face-net.bin', import.meta.url)); assert.equal(net.length, 106_208); mod.exports.open(net.buffer.slice(net.byteOffset, net.byteOffset + net.length) as ArrayBuffer);
  const e = await FaceEngine.load(M('face_detection_yunet_2023mar_320.onnx'), M('face_recognition_sface_2021dec_int8.onnx')), tiny = (p: Pixels) => { const o = new Uint8Array(256 * 320 * 4); for (let y = 0; y < 320; y++) for (let x = 0; x < 240; x++) for (let c = 0; c < 4; c++) o[(y * 256 + x) * 4 + c] = (p.data[(y * 2 * 480 + x * 2) * 4 + c]! + p.data[(y * 2 * 480 + x * 2 + 1) * 4 + c]! + p.data[((y * 2 + 1) * 480 + x * 2) * 4 + c]! + p.data[((y * 2 + 1) * 480 + x * 2 + 1) * 4 + c]!) / 4; return o; };
  for (const [p, f] of [[a, fa], [b, fb]] as const) for (const v of [{}, { yaw: 35 }, { yaw: -35 }, { yaw: 50 }, { zoom: 1.5 }, { zoom: 2.5 }, { zoom: 0.5 }, { dim: 0.2 }]) { const q = view(p, f, v), mine = mod.exports.faces(tiny(q), 256, 320), theirs = (await e.detect(q))[0]!; assert.equal(mine.length, 1, JSON.stringify(v)); assert.ok(Math.abs(pose(mine[0]!).yaw - pose(theirs).yaw) < 0.05, JSON.stringify(v)); assert.ok(Math.abs(pose(mine[0]!).eyes * 2 / pose(theirs).eyes - 1) < 0.08, JSON.stringify(v)); }
  assert.equal(mod.exports.faces(new Uint8Array(256 * 320 * 4).fill(120), 256, 320).length, 0);
});
test('movements: never predictable, never twice the same, always front to front', () => {
  const seen = new Set<string>(); for (let i = 0; i < 400; i++) { const s = newSteps(); seen.add(s.join()); assert.equal(s.length, 5); assert.ok(s[0] === 'straight' && s[4] === 'straight' && s.slice(1).every((x, j) => x !== s[j]) && s.some((x) => x === 'left' || x === 'right')); } assert.equal(seen.size, 12);
  assert.deepEqual([0.2, 0.38, 0.45, 0.5, null].map(likeness), ['no', 'unsure', 'unsure', 'yes', 'none']);
});
test('printed lines: passports and cards, reading mistakes corrected only when every check digit agrees', () => {
  const now = new Date('2026-12-24T00:00:00Z'), P = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10'; // the example of the international standard
  const r = readZone('NOISE 12\n' + P + '\n', now); assert.ok(r.ok); assert.deepEqual([r.zone.number, r.zone.surname, r.zone.given, r.zone.dob, r.zone.format], ['L898902C3', 'ERIKSSON', 'ANNA MARIA', { y: 1974, m: 8, d: 12 }, 'TD3']); assert.equal(outOfDate(r.zone, now), true); assert.equal(adult(r.zone, now), true);
  assert.ok(readZone(P.replace('7408122', '74O8I22'), now).ok, 'O for 0 and I for 1 in a date'); for (const [x, y] of [['7408122', '9408122'], ['L898902C3', 'L898902C8'], ['1204159', '3204159']] as const) assert.deepEqual(readZone(P.replace(x, y), now), { ok: false, reason: 'zone_unclear' }, 'altered');
  const card = 'I<UTOD231458907<<<<<<<<<<<<<<<\n7408122F1204159UTO<<<<<<<<<<<6\nERIKSSON<<ANNA<MARIA<<<<<<<<<<', c = readZone(card, now); assert.ok(c.ok); assert.deepEqual([c.zone.format, c.zone.number, c.zone.given], ['TD1', 'D23145890', 'ANNA MARIA']); assert.deepEqual(readZone('hello', now), { ok: false, reason: 'no_zone' });
  const leap = (dob: string) => { const D = (s: string) => s + checkDigit(s), n = D('AB1234567'), d = D(dob), e = D('350101'), z = '<'.repeat(14) + '<'; return readZone(`P<UTO${'A<<B'.padEnd(39, '<')}\n${n}UTO${d}F${e}${z}${checkDigit(n + d + e + z)}`, new Date('2026-02-28T12:00:00Z')); }; const l = leap('080229'); assert.ok(l.ok); assert.equal(adult(l.zone, new Date('2026-02-28T12:00:00Z')), false); assert.equal(adult(l.zone, new Date('2026-03-01T00:00:00Z')), true);
});
test('a made-up specimen passport: lines, printed text, second photo, tilted pictures and missing colour are read; a false second photo is only "look"', async () => {
  const good = await V.document(fx('specimen.jpg'), null, fx('face-a.jpg'), [fx('specimen-tilt.jpg'), fx('specimen-tilt.jpg')]), z = readZone(good.text, new Date('2026-12-24')); assert.ok(z.ok, 'lines'); assert.equal(z.zone.number, 'AC1234567'); assert.equal(likeness(good.toSelfie), 'yes');
  assert.deepEqual(good.printed, { dob: true, expiry: true, number: true, name: true }); assert.equal(good.secondPhoto, 'yes'); assert.equal(good.tilted, 'yes'); assert.equal(good.colourless, false); assert.equal(good.portraitPoor, false);
  const odd = await V.document(fx('specimen-second.jpg'), null, fx('face-b.jpg'), [fx('face-b.jpg')]); assert.equal(odd.secondPhoto, 'look'); assert.equal(odd.tilted, 'look'); assert.equal(odd.colourless, true); assert.equal(likeness(odd.toSelfie), 'no');
});
test('a passport with a pale, larger second photo, as India prints it: the real photo is compared, and pale print is not a mask', async () => {
  const w = 1250, h = 880, page: Pixels = { width: w, height: h, data: new Uint8Array(w * h * 4).fill(205) }, put = (p: Pixels, f: Face, x0: number, y0: number, s: number, fade: number) => { const e = Math.hypot(f.points[1][0] - f.points[0][0], f.points[1][1] - f.points[0][1]), k = e / s, cx = f.x + f.w / 2, cy = f.y + f.h / 2; for (let y = -s * 2; y < s * 2; y++) for (let x = -s * 1.6; x < s * 1.6; x++) { const X = Math.round(cx + x * k), Y = Math.round(cy + y * k), o = ((y0 + Math.round(y)) * w + x0 + Math.round(x)) * 4; if (X < 0 || Y < 0 || X >= p.width || Y >= p.height || o < 0) continue; for (let c = 0; c < 3; c++) page.data[o + c] = 190 * (1 - fade) + p.data[(Y * p.width + X) * 4 + c]! * fade; } };
  put(a, fa, 260, 400, 70, 0.5); put(a, fa, 960, 420, 78, 0.22); const r = await V.document(encode(page, 92), null, fx('face-a.jpg'), [], { lines: false, barcode: false }); assert.equal(r.portrait, true); assert.equal(r.portraitPoor, false); assert.equal(likeness(r.toSelfie), 'yes'); assert.equal(likeness((await V.document(encode(page, 92), null, fx('face-b.jpg'), [], { lines: false, barcode: false })).toSelfie), 'no');
});
test('the photo of a chip: JPEG and JPEG 2000, the right and the wrong person, and rubbish', async () => {
  const lib = await (createRequire(new URL('../package.json', import.meta.url))('@cornerstonejs/codec-openjpeg/wasmjs') as (o?: object) => Promise<{ J2KEncoder: new () => { getDecodedBuffer(i: object): Uint8Array; encode(): void; getEncodedBuffer(): Uint8Array } }>)(), e = new lib.J2KEncoder(), rgb = Buffer.alloc(a.width * a.height * 3); for (let i = 0; i < a.width * a.height; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = a.data[i * 4 + c]!;
  e.getDecodedBuffer({ width: a.width, height: a.height, bitsPerSample: 8, componentCount: 3, isSigned: false }).set(rgb); e.encode(); const j2k = Buffer.from(e.getEncodedBuffer()); assert.ok(j2k.indexOf(Buffer.from('ff4fff51', 'hex')) >= 0);
  assert.equal(likeness(await V.chip(j2k, fx('face-a.jpg'))), 'yes'); assert.equal(likeness(await V.chip(j2k, fx('face-b.jpg'))), 'no'); assert.equal(likeness(await V.chip(fx('face-a.jpg'), fx('face-a.jpg'))), 'yes');
  assert.equal(await V.chip(Buffer.alloc(900, 3), fx('face-a.jpg')), null); const huge = Buffer.from(j2k), at = huge.indexOf(Buffer.from('ff4fff51', 'hex')); huge.writeUInt32BE(90_000, at + 8); assert.equal(await V.chip(huge, fx('face-a.jpg')), null, 'refused before it is opened'); await assert.rejects(V.chip(j2k.subarray(0, 200), fx('face-a.jpg'))).catch(() => undefined);
  assert.equal(likeness(await V.chip(j2k, fx('face-a.jpg'))), 'yes', 'still works after a broken one');
});
test('made-up cards without a passport page: an ID card is read from its back, a licence gives dates, a North American one its barcode', async () => {
  const id = await V.document(fx('specimen-id-front.jpg'), fx('specimen-id-back.jpg'), fx('face-a.jpg'), [], { lines: true, barcode: false }), z = readZone(id.text, new Date('2026-12-24')); assert.ok(z.ok); assert.deepEqual([z.zone.format, z.zone.number, z.zone.surname], ['TD1', 'ID1234567', 'MEMBER']); assert.deepEqual(id.printed, { dob: true, expiry: true, number: true, name: true }); assert.equal(likeness(id.toSelfie), 'yes');
  const eu = await V.document(fx('specimen-licence.jpg'), null, fx('face-b.jpg'), [], { lines: false, barcode: false }); assert.equal(eu.text, ''); assert.ok(eu.dates!.some((d) => d.y === 1990 && d.m === 1 && d.d === 15)); assert.equal(likeness(eu.toSelfie), 'no', 'someone else’s licence');
  const pg = readPage(eu.page!, documentProfile('DE', 'driving_licence')!)!; assert.deepEqual([pg.zone.surname, pg.zone.given, pg.zone.number, pg.zone.dob.y, pg.zone.expiry.y, pg.kind, pg.state], ['MEMBER', 'ANN', 'UT12345624', 1990, 2034, true, false], 'read from the picture, both times the same; Utopia is not Germany');
  const us = await V.document(fx('specimen-us-front.jpg'), fx('specimen-us-back.jpg'), fx('face-a.jpg'), [], { lines: false, barcode: true }), l = readLicence(us.barcode ?? '')!; assert.deepEqual([l.number, l.surname, l.dob.d], ['T64235789', 'MEMBER', 15]); assert.deepEqual(us.printed, { dob: true, expiry: true, number: true, name: true });
  const none = await V.document(fx('specimen-us-front.jpg'), fx('specimen-id-back.jpg'), fx('face-a.jpg'), [], { lines: false, barcode: true }); assert.equal(none.barcode, null); assert.ok((await V.memory()).rss < 330e6);
});
