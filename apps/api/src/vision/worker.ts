// A separate process that looks at pictures. It gets no settings, no database address and no secrets, keeps nothing on disk, and ends when idle, which returns its memory and every face number with it.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { covering, decode, dhash, FaceEngine, pose, quality, similarity, type Face, type Pixels } from './faces.ts';
import type { FrameFacts, LiveFacts } from '../trust/checks/decide.ts';
import type { Job, Answer } from './client.ts';

const dir = new URL('../../models/', import.meta.url), HASH: Record<string, string> = JSON.parse(readFileSync(new URL('models.json', dir), 'utf8'));
function model(name: string): Buffer { const b = readFileSync(new URL(name, dir)); if (createHash('sha256').update(b).digest('hex') !== HASH[name]) throw new Error('model file changed'); return b; }
let engine: Promise<FaceEngine> | null = null;
const faces = (): Promise<FaceEngine> => (engine ??= FaceEngine.load(model('face_detection_yunet_2023mar_320.onnx'), model('face_recognition_sface_2021dec_int8.onnx')));

const NONE: FrameFacts = { faces: 0, yaw: 0, eyes: 0, light: 0, contrast: 0, sharp: 0, covered: null, glare: false, detail: 0, cut: false };
interface Seen { px: Pixels; face: Face | null; facts: FrameFacts }
async function look(b: Uint8Array, beside = 0.12): Promise<Seen | null> {
  const px = decode(b); if (!px) return null; const all = await (await faces()).detect(px); all.sort((a, z) => z.w * z.h - a.w * a.h);
  const f = all[0]; if (!f) return { px, face: null, facts: NONE };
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
  m.FS.writeFile('/ocrb.traineddata', model('ocrb_int.traineddata')); const api = new m.TessBaseAPI(); if (api.Init('/', 'ocrb', 1) !== 0) throw new Error('reader did not start');
  api.SetVariable('tessedit_char_whitelist', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<'); return { m, api };
})());
/** Grey copy of part of the picture, `turns` quarter turns clockwise, as PGM. */
function grey(p: Pixels, from: number, turns: number): Uint8Array {
  const sw = p.width, sh = p.height, w = turns % 2 ? sh : sw, h = turns % 2 ? sw : sh, y0 = Math.floor(h * from), out = Buffer.alloc(w * (h - y0));
  for (let y = y0; y < h; y++) for (let x = 0; x < w; x++) { const [sx, sy] = turns === 0 ? [x, y] : turns === 1 ? [y, sh - 1 - x] : turns === 2 ? [sw - 1 - x, sh - 1 - y] : [sw - 1 - y, x], o = (sy! * sw + sx!) * 4; out[(y - y0) * w + x] = 0.299 * p.data[o]! + 0.587 * p.data[o + 1]! + 0.114 * p.data[o + 2]!; }
  return Buffer.concat([Buffer.from(`P5\n${w} ${h - y0}\n255\n`), out]);
}
async function lines(p: Pixels, zone: typeof import('../trust/checks/mrz.ts')): Promise<string> {
  const { m, api } = await reader(); let best = '';
  for (const [from, turns] of [[0.6, 0], [0, 0], [0.6, 2], [0, 1], [0, 3]] as const) {
    m.FS.writeFile('/input', grey(p, from, turns)); api.SetPageSegMode(6); if (api.SetImageFile(1, 0) === 1) continue; api.Recognize(null); const t = api.GetUTF8Text(); m.FS.unlink('/input');
    const r = zone.readZone(t); if (r.ok) return t; if (r.reason === 'zone_unclear' && !best) best = t;
  }
  return best;
}
async function read(front: Uint8Array, back: Uint8Array | null): Promise<{ readable: boolean; text: string }> {
  const zone = await import('../trust/checks/mrz.ts'), b = back ? decode(back) : null; let text = '', f: Pixels | null = null;
  if (b) text = await lines(b, zone); if (!zone.readZone(text).ok) { f = decode(front); if (f) text = (await lines(f, zone)) || text; }
  return { readable: back ? !!b : !!f, text };
}
async function compare(front: Uint8Array, selfie: Uint8Array): Promise<{ portrait: boolean; toSelfie: number | null; portraitPoor: boolean }> {
  const seen = await look(front), a = await embed(seen), c = await embed(await look(selfie)); const p = seen?.facts; return { portrait: !!seen?.face, toSelfie: a && c ? similarity(a, c) : null, portraitPoor: !!p && (p.detail < 24 || p.sharp < 2.4 || p.contrast < 12 || p.light < 35 || p.glare || p.covered !== null) };
}

process.on('message', (j: Job) => {
  void (async () => {
    let a: Answer;
    try { a = j.kind === 'live' ? { id: j.id, ok: true, value: await live(j.frames, j.other) } : j.kind === 'read' ? { id: j.id, ok: true, value: await read(j.front, j.back) } : j.kind === 'compare' ? { id: j.id, ok: true, value: await compare(j.front, j.selfie) } : { id: j.id, ok: true, value: { rss: process.memoryUsage().rss } }; }
    catch (e) { a = { id: j.id, ok: false, error: e instanceof Error ? e.name : 'unknown' }; } // never the message: it could quote the text that was read
    process.send!(a);
  })();
});
process.on('disconnect', () => process.exit(0));
