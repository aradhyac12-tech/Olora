// Real models on real portraits (both are works of the United States government: an astronaut and a former president). The turning head is computed from one portrait, see support/turnFace.ts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FaceEngine, dhash, type Face, type Pixels } from '../src/vision/faces.ts';
import { jpegSize } from '../src/vision/size.ts';
import { LocalVision } from '../src/vision/client.ts';
import { likeness, newSteps, photoVerdict, type Step } from '../src/trust/checks/decide.ts';
import { readZone, adult, outOfDate } from '../src/trust/checks/mrz.ts';
import { checkDigit } from '../src/trust/idv/passport.ts';
import { encode, load, view, type View } from './support/turnFace.ts';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url)), M = (n: string) => readFileSync(new URL(`../models/${n}`, import.meta.url));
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
  assert.equal(photoVerdict(steps, await V.live(steps.map(() => Buffer.alloc(3000, 1)), fx('face-a.jpg'))).code, 'no_face'); assert.equal(photoVerdict(steps, await V.live(shoot(a, fa), null)).code, 'profile_no_face');
});
test('the worker survives a job that fails, refuses a long queue, and leaves no process behind', async () => {
  const w = new LocalVision(), jobs = Array.from({ length: 9 }, () => w.live([Buffer.alloc(10)], null).then(() => 'ok', (e: Error) => e.name)); const r = await Promise.all(jobs); assert.ok(r.includes('VisionBusy') && r.includes('ok')); w.stop();
});
test('a picture is measured before it is unpacked, and the picture hash survives saving again', () => {
  const huge = Buffer.from(fx('face-a.jpg')); for (let i = 2; i < huge.length; i++) if (huge[i] === 0xff && huge[i + 1] === 0xc0) { huge.writeUInt16BE(60000, i + 5); huge.writeUInt16BE(60000, i + 7); break; } assert.equal(jpegSize(huge)!.width, 60000); assert.throws(() => load(huge));
  const bits = (x: string, y: string) => [...(BigInt('0x' + x) ^ BigInt('0x' + y)).toString(2)].filter((c) => c === '1').length; assert.ok(bits(dhash(a), dhash(load(encode(a, 60)))) <= 4); assert.ok(bits(dhash(a), dhash(b)) > 10);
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
