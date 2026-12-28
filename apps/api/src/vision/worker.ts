// A separate process that looks at pictures. It gets no settings, no database address and no secrets, keeps nothing on disk, and ends when idle, which returns its memory and every face number with it.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { covering, decode, dhash, FaceEngine, pose, quality, similarity, type Face, type Pixels } from './faces.ts';
import { SAME_PERSON, type FrameFacts, type LiveFacts } from '../trust/checks/decide.ts';
import type { Job, Answer, DocumentParts } from './client.ts';
import type { Zone } from '../trust/checks/mrz.ts';
import type { Ymd } from '../trust/idv/age.ts';
import type { Printed } from '../trust/checks/printed.ts';
import { MAX_PIXELS } from './size.ts';

const dir = new URL('../../models/', import.meta.url), HASH: Record<string, string> = JSON.parse(readFileSync(new URL('models.json', dir), 'utf8'));
function model(name: string): Buffer { const b = readFileSync(new URL(name, dir)); if (createHash('sha256').update(b).digest('hex') !== HASH[name]) throw new Error('model file changed'); return b; }
let engine: Promise<FaceEngine> | null = null;
const faces = (): Promise<FaceEngine> => (engine ??= FaceEngine.load(model('face_detection_yunet_2023mar_320.onnx'), model('face_recognition_sface_2021dec_int8.onnx')));

const NONE: FrameFacts = { faces: 0, yaw: 0, eyes: 0, light: 0, contrast: 0, sharp: 0, covered: null, glare: false, detail: 0, cut: false };
interface Seen { px: Pixels; face: Face | null; facts: FrameFacts }
async function look(b: Uint8Array, beside = 0.12, printed = false): Promise<Seen | null> {
  const px = decode(b); return px ? seen(px, beside, printed) : null;
}
/** Of the whole picture: tells a black picture from one without a face. */
function brightness(p: Pixels): number { let s = 0, n = 0; for (let i = 0; i < p.width * p.height; i += 97) { s += 0.299 * p.data[i * 4]! + 0.587 * p.data[i * 4 + 1]! + 0.114 * p.data[i * 4 + 2]!; n++; } return s / (n || 1); }
async function seen(px: Pixels, beside = 0.12, printed = false): Promise<Seen> {
  const all = await (await faces()).detect(px); all.sort((a, z) => z.w * z.h - a.w * a.h);
  // Some passports (India) repeat the photo pale and a little larger. Among faces of about the same size the real photo is the one with more contrast.
  if (printed && all.length > 1) { const near = all.filter((f) => f.w * f.h >= all[0]!.w * all[0]!.h * 0.5), best = near.map((f) => ({ f, c: quality(px, f).contrast })).sort((a, z) => z.c - a.c)[0]!.f; all.splice(all.indexOf(best), 1); all.unshift(best); }
  const f = all[0]; if (!f) return { px, face: null, facts: { ...NONE, light: brightness(px) } };
  const n = all.filter((o) => o.w * o.h > f.w * f.h * beside).length, p = pose(f), q = quality(px, f), k = covering(px, f), out = Math.max(-f.x, -f.y, f.x + f.w - px.width, f.y + f.h - px.height) / f.w; // a tiny face far behind is not a second person in the picture
  return { px, face: f, facts: { faces: n, yaw: p.yaw, eyes: (p.eyes * 480) / Math.min(px.width, px.height), light: q.light, contrast: q.contrast, sharp: q.sharp, covered: k.covered, glare: k.glare, detail: p.eyes, cut: out > 0.18 } };
}
const embed = async (s: Seen | null | undefined): Promise<Float32Array | null> => (s?.face ? (await faces()).embed(s.px, s.face) : null);

async function live(frames: Uint8Array[], other: Uint8Array | null): Promise<LiveFacts & { otherHash: string | null }> {
  const facts: FrameFacts[] = []; let first: Float32Array | null = null, last: Float32Array | null = null, turned: Float32Array | null = null, most = 0;
  for (let i = 0; i < frames.length; i++) {
    const s = await look(frames[i]!); facts.push(s?.facts ?? NONE); if (!s?.face) continue;
    if (i === 0) first = await embed(s); else if (i === frames.length - 1) last = await embed(s);
    else if (Math.abs(s.facts.yaw - facts[0]!.yaw) > most) { most = Math.abs(s.facts.yaw - facts[0]!.yaw); turned = await embed(s); }
  }
  const o = other ? await look(other, 0.35) : null, // friends in the background are fine on a profile photo, as long as it is clear who it is about
     oe = first ? await embed(o) : null, like = (a: Float32Array | null, b: Float32Array | null) => (a && b ? similarity(a, b) : null);
  return { frames: facts, profile: o ? o.facts : null, toProfile: like(first, oe), toTurned: like(first, turned), toLast: like(first, last), otherHash: o ? dhash(o.px) : null };
}

// ---- reading the printed lines
type Tess = { FS: { writeFile(p: string, d: Uint8Array): void; unlink(p: string): void }; TessBaseAPI: new () => { Init(p: string, l: string, oem: number): number; SetVariable(k: string, v: string): void; SetPageSegMode(m: number): void; SetImageFile(e: number, a: number): number; Recognize(m: null): number; GetUTF8Text(): string; End(): void } };
let ocr: Promise<{ m: Tess; api: InstanceType<Tess['TessBaseAPI']> }> | null = null;
const reader = () => (ocr ??= (async () => {
  const core = createRequire(import.meta.url)('tesseract.js-core/tesseract-core-simd-lstm.js') as (o: object) => Promise<Tess>, m = await core({ print() {}, printErr() {} });
  return { m, api: new m.TessBaseAPI() };
})()); let alphabet = '';
async function use(a: 'ocrb' | 'eng') {
  const r = await reader(); if (alphabet === a) return r; if (alphabet) r.api.End();
  r.m.FS.writeFile(`/${a}.traineddata`, model(a === 'ocrb' ? 'ocrb_int.traineddata' : 'eng_fast.traineddata')); if (r.api.Init('/', a, 1) !== 0) throw new Error('reader did not start'); r.m.FS.unlink(`/${a}.traineddata`);
  r.api.SetVariable('tessedit_char_whitelist', a === 'ocrb' ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<' : ''); alphabet = a; return r;
}
/** Grey copy of part of the picture, `turns` quarter turns clockwise, as PGM. */
function grey(p: Pixels, from: number, turns: number): Uint8Array {
  const sw = p.width, sh = p.height, w = turns % 2 ? sh : sw, h = turns % 2 ? sw : sh, y0 = Math.floor(h * from), out = Buffer.alloc(w * (h - y0));
  for (let y = y0; y < h; y++) for (let x = 0; x < w; x++) { const [sx, sy] = turns === 0 ? [x, y] : turns === 1 ? [y, sh - 1 - x] : turns === 2 ? [sw - 1 - x, sh - 1 - y] : [sw - 1 - y, x], o = (sy! * sw + sx!) * 4; out[(y - y0) * w + x] = 0.299 * p.data[o]! + 0.587 * p.data[o + 1]! + 0.114 * p.data[o + 2]!; }
  return Buffer.concat([Buffer.from(`P5\n${w} ${h - y0}\n255\n`), out]);
}
async function lines(p: Pixels, zone: typeof import('../trust/checks/mrz.ts')): Promise<{ text: string; turns: number }> {
  const { m, api } = await use('ocrb'); let best = '';
  for (const [from, turns] of [[0.6, 0], [0, 0], [0.6, 2], [0, 1], [0, 3]] as const) {
    m.FS.writeFile('/input', grey(p, from, turns)); api.SetPageSegMode(6); if (api.SetImageFile(1, 0) === 1) continue; api.Recognize(null); const t = api.GetUTF8Text(); m.FS.unlink('/input');
    const r = zone.readZone(t); if (r.ok) return { text: t, turns }; if (r.reason === 'zone_unclear' && !best) best = t;
  }
  return { text: best, turns: 0 };
}
/** The other printed text on the page, compared with the lines here, so that only four yes/no answers leave this process. */
async function printed(p: Pixels, turns: number, z: Zone): Promise<Printed | null> {
  const { printedAgrees, found } = await import('../trust/checks/printed.ts'), { m, api } = await use('eng'); let best: Printed | null = null;
  for (const t of [turns, (turns + 2) % 4]) { m.FS.writeFile('/input', grey(p, 0, t)); api.SetPageSegMode(11); if (api.SetImageFile(1, 0) === 1) continue; api.Recognize(null); const a = printedAgrees(api.GetUTF8Text(), z); m.FS.unlink('/input'); if (!best || found(a) > found(best)) best = a; if (found(a)) break; }
  return best;
}
/** Hardly any colour anywhere: often a black-and-white copy. Compares the colour of small areas with the average, so warm or cold light does not count. */
function colourless(p: Pixels): boolean {
  const a: number[] = [], b: number[] = []; for (let y = 4; y < p.height - 4; y += 24) for (let x = 4; x < p.width - 4; x += 24) { let r = 0, g = 0, u = 0; for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) { const o = ((y + j) * p.width + x + i) * 4; r += p.data[o]!; g += p.data[o + 1]!; u += p.data[o + 2]!; } const s = Math.max(48, r + g + u); a.push((r - g) / s); b.push((u - g) / s); }
  const spread = (v: number[]): number => { const m = v.reduce((q, x) => q + x, 0) / v.length; return Math.sqrt(v.reduce((q, x) => q + (x - m) ** 2, 0) / v.length); }; return a.length > 50 && spread(a) + spread(b) < 0.018;
}
/** The same picture with stronger contrast: paper white, ink black. A second, different look at the same words. */
function stronger(pgm: Uint8Array): Uint8Array {
  let at = 0, n = 0; while (n < 3) if (pgm[at++] === 10) n++; const o = pgm.slice(), h = new Array<number>(256).fill(0); for (let i = at; i < o.length; i++) h[o[i]!]!++;
  const all = o.length - at; let lo = 0, hi = 255, s = 0; while (lo < 200 && (s += h[lo]!) < all * 0.02) lo++; s = 0; while (hi > 55 && (s += h[hi]!) < all * 0.4) hi--; hi = Math.max(hi, lo + 40); for (let i = at; i < o.length; i++) o[i] = Math.max(0, Math.min(255, ((o[i]! - lo) * 255) / (hi - lo))); return o;
}
/** The printed text of a document without lines, read twice in two ways, and the dates in it. Both readings go to trust/checks/page.ts, which trusts only what they agree on. */
async function page(p: Pixels): Promise<{ dates: Ymd[]; texts: string[] }> {
  const { datesIn } = await import('../trust/checks/printed.ts'), { m, api } = await use('eng'), say = (pgm: Uint8Array, mode: number): string => { m.FS.writeFile('/input', pgm); api.SetPageSegMode(mode); if (api.SetImageFile(1, 0) === 1) return ''; api.Recognize(null); const t = api.GetUTF8Text(); m.FS.unlink('/input'); return t; };
  for (const t of [0, 2]) { const g = grey(p, 0, t), one = say(g, 11), d = datesIn(one); if (d.length) return { dates: d, texts: [one, say(stronger(g), 6)] }; } return { dates: [], texts: [] };
}
async function barcode(p: Pixels): Promise<string | null> {
  const z = await import('zxing-wasm/reader'), wasm = readFileSync(createRequire(import.meta.url).resolve('zxing-wasm/reader/zxing_reader.wasm')); z.prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer } });
  const r = await z.readBarcodes({ data: new Uint8ClampedArray(p.data.buffer, p.data.byteOffset, p.data.byteLength), width: p.width, height: p.height, colorSpace: 'srgb' } as ImageData, { formats: ['PDF417'], tryHarder: true, maxNumberOfSymbols: 1, textMode: 'Plain' }); return r[0]?.isValid ? r[0].text : null;
}
/** In how many of its 64 points two picture hashes differ. */
const apart = (a: string, b: string): number => [...a].reduce((n, c, i) => n + [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4][parseInt(c, 16) ^ parseInt(b[i] ?? '0', 16)]!, 0);
async function read(front: Uint8Array, back: Uint8Array | null, parts: DocumentParts): Promise<{ readable: boolean; text: string; barcode: string | null; dates: Ymd[]; printed: Printed | null; colourless: boolean; sidesAlike: boolean; linesInFront: boolean; page: string[] }> {
  const zone = await import('../trust/checks/mrz.ts'), b = back ? decode(back) : null; let text = '', turns = 0, linesInFront = false; const f = decode(front);
  let code: string | null = null;
  if (parts.barcode) for (const p of [b, f]) if (p && !code) try { code = await barcode(p); } catch { /* then it was not read */ }
  if (parts.lines && b) text = (await lines(b, zone)).text; if (parts.lines && !zone.readZone(text).ok && f) { const l = await lines(f, zone); text = l.text || text; turns = l.turns; linesInFront = !!b && zone.readZone(text).ok; }
  const r = zone.readZone(text), known = r.ok ? r.zone : code ? (await import('../trust/checks/barcode.ts')).readLicence(code) : null; let seenDates: Ymd[] = [], texts: string[] = [];
  let more: Printed | null = null; if (f) try { if (known) more = await printed(f, turns, known); else ({ dates: seenDates, texts } = await page(f)); } catch { /* an extra, never a reason to fail */ }
  return { readable: !!f && (!back || !!b), text, barcode: code, dates: seenDates, page: texts, printed: more, colourless: !!f && colourless(f), sidesAlike: !!f && !!b && apart(dhash(f), dhash(b)) <= 4, linesInFront };
}
function part(p: Pixels, x: number, y: number, w: number, h: number): Pixels { const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y)), W = Math.min(p.width - x0, Math.floor(w)), H = Math.min(p.height - y0, Math.floor(h)), data = new Uint8Array(W * H * 4); for (let r = 0; r < H; r++) data.set(p.data.subarray(((y0 + r) * p.width + x0) * 4, ((y0 + r) * p.width + x0 + W) * 4), r * W * 4); return { width: W, height: H, data }; }
/** The small repeated photo of many passports: searched beside the main one, then looked at up close, because its points are too coarse from afar. */
async function smallPhoto(p: Pixels, f: Face): Promise<Float32Array | null> {
  const e = await faces(), left = f.x - f.w * 0.6, right = f.x + f.w * 1.6, sides: Array<[number, number]> = [[right, p.width - right], [0, left]]; let best: { px: Pixels; f: Face } | null = null;
  for (const [x, w] of sides) { if (w < p.width * 0.15 || w < 64) continue; const half = w > p.height ? [[x, w / 2 + p.height * 0.1], [x + w / 2 - p.height * 0.1, w / 2 + p.height * 0.1]] as const : [[x, w]] as const; for (const [a, b] of half) { const px = part(p, a, 0, b, p.height); for (const g of await e.detect(px)) if (g.w > 18 && (!best || g.w * g.h > best.f.w * best.f.h)) best = { px, f: g }; } }
  if (!best) return null; const g = best.f, near = part(best.px, g.x - g.w, g.y - g.h, g.w * 3, g.h * 3); if (near.width < 40 || near.height < 40) return null; const again = (await e.detect(near)).sort((a, z) => z.w * z.h - a.w * a.h)[0]; return again ? e.embed(near, again) : e.embed(best.px, g);
}
async function compare(front: Uint8Array, selfie: Uint8Array, tilts: Uint8Array[]): Promise<{ portrait: boolean; toSelfie: number | null; portraitPoor: boolean; secondPhoto: 'yes' | 'look' | 'none'; tilted: 'yes' | 'look' | 'none' }> {
  const s = await look(front, 0.12, true), a = await embed(s), c = await embed(await look(selfie)); const p = s?.facts;
  // Only "same" is ever said by the computer here. Faint repeated photos and tilted pictures are hard to compare, so everything else means "please look".
  const small = a && s?.face ? await smallPhoto(s.px, s.face) : null, second = small ? (similarity(a!, small) >= SAME_PERSON ? 'yes' : 'look') : 'none'; let tilted: 'yes' | 'look' | 'none' = 'none';
  if (a) for (const t of tilts) { const e = await embed(await look(t, 0.12, true)); if (!e || similarity(a, e) < SAME_PERSON) { tilted = 'look'; break; } tilted = 'yes'; }
  return { secondPhoto: second, tilted, portrait: !!s?.face, toSelfie: a && c ? similarity(a, c) : null, portraitPoor: !!p && (p.detail < 24 || p.sharp < 2.4 || p.contrast < 12 || p.light < 35 || p.glare) };
}

// ---- the photo from a passport chip, against the live picture
type J2k = { J2KDecoder: new () => { getEncodedBuffer(n: number): Uint8Array; decode(): void; getFrameInfo(): { width: number; height: number; bitsPerSample: number; componentCount: number; isSigned: boolean }; getDecodedBuffer(): Uint8Array; delete?(): void } };
async function jpeg2000(b: Uint8Array): Promise<Pixels | null> {
  const v = Buffer.from(b.buffer, b.byteOffset, b.byteLength), at = v.indexOf(Buffer.from('ff4fff51', 'hex')); if (at < 0 || at + 24 > v.length) return null; const w = v.readUInt32BE(at + 8) - v.readUInt32BE(at + 16), h = v.readUInt32BE(at + 12) - v.readUInt32BE(at + 20); if (!(w >= 64 && h >= 64 && w * h <= MAX_PIXELS)) return null; // the size is checked before anything is opened
  const lib = await (createRequire(import.meta.url)('@cornerstonejs/codec-openjpeg/decodewasmjs') as (o?: object) => Promise<J2k>)({ print() {}, printErr() {} }), d = new lib.J2KDecoder(); d.getEncodedBuffer(v.length).set(v); d.decode();
  const i = d.getFrameInfo(), s = d.getDecodedBuffer(), n = i.componentCount; if (i.bitsPerSample !== 8 || i.isSigned || i.width * i.height > MAX_PIXELS || (n !== 1 && n !== 3) || s.length < i.width * i.height * n) return null;
  const data = new Uint8Array(i.width * i.height * 4); for (let k = 0; k < i.width * i.height; k++) { data[k * 4] = s[k * n]!; data[k * 4 + 1] = s[k * n + (n === 3 ? 1 : 0)]!; data[k * 4 + 2] = s[k * n + (n === 3 ? 2 : 0)]!; data[k * 4 + 3] = 255; } return { width: i.width, height: i.height, data };
}
async function chip(photo: Uint8Array, selfie: Uint8Array): Promise<{ toSelfie: number | null }> {
  const px = decode(photo) ?? (await jpeg2000(photo)), a = px ? await embed(await seen(px)) : null, c = a ? await embed(await look(selfie)) : null; return { toSelfie: a && c ? similarity(a, c) : null };
}

process.on('message', (j: Job) => {
  void (async () => {
    let a: Answer;
    try { a = j.kind === 'live' ? { id: j.id, ok: true, value: await live(j.frames, j.other) } : j.kind === 'read' ? { id: j.id, ok: true, value: await read(j.front, j.back, j.parts) } : j.kind === 'chip' ? { id: j.id, ok: true, value: await chip(j.photo, j.selfie) } : j.kind === 'prepare' ? { id: j.id, ok: true, value: await (await import('./prepare.ts')).prepare(j.file, { turns: j.turns, cut: j.cut }) } : j.kind === 'compare' ? { id: j.id, ok: true, value: await compare(j.front, j.selfie, j.tilts) } : { id: j.id, ok: true, value: { rss: process.memoryUsage().rss } }; }
    catch (e) { a = { id: j.id, ok: false, error: e instanceof Error ? e.name : 'unknown' }; } // never the message: it could quote the text that was read
    process.send!(a);
  })();
});
process.on('disconnect', () => process.exit(0));
