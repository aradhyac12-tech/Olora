// A photograph from someone's gallery becomes one plain JPEG: upright, not larger than needed, without place, time or any other text the file carried.
// Runs only in the picture worker. Nothing is improved, invented or sharpened: pixels are turned, cut and made smaller, nothing else.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import sharp, { type Metadata, type Sharp } from 'sharp';
import { pictureKind, type PictureKind } from './kind.ts';
import { jpegHeld } from './size.ts';

/** Part of the picture to keep, as shares of its width and height, after turning. */
export interface Cut { x: number; y: number; w: number; h: number }
export type PictureProblem = 'unsupported' | 'corrupt' | 'too_small' | 'too_large';
export type PictureIssue = 'small' | 'blurry' | 'dark' | 'glare';
export type Prepared = { ok: true; jpeg: Buffer; kind: PictureKind; /** Size of the file that arrived, as shown upright. */ from: { width: number; height: number }; width: number; height: number; upright: boolean; smaller: boolean; /** The file names a picture program. */ program: boolean; issues: PictureIssue[] } | { ok: false; problem: PictureProblem };

/** Pixels each kind may have before it is opened. Ordinary JPEG and PNG are read in strips, the other two need the whole picture in memory. */
const PIXELS: Record<PictureKind, number> = { jpeg: 64_000_000, png: 40_000_000, webp: 25_000_000, heic: 17_000_000 };
/** Pixels alone do not say how much memory a file needs: progressive JPEG and interlaced PNG must be held whole, 16-bit PNG twice as large. Above this the phone is asked for a smaller copy.
 *  The API and this process share 512 MB on the server, so a file that asks for more would stop Olora for everybody. */
const HELD = 120_000_000;
/** Where our own reading of a JPEG header fails, or says less than the decoder's own "progressive", the most it could need counts, never "ordinary". */
function heldWhole(kind: PictureKind, file: Buffer, m: Metadata): number {
  const pixels = m.width! * m.height!, channels = m.channels ?? 4; if (kind === 'png') return m.isProgressive ? pixels * channels * (m.depth === 'ushort' ? 2 : 1) : 0;
  if (kind !== 'jpeg') return 0; const own = jpegHeld(file); return own === null || (m.isProgressive && own < pixels * 2) ? pixels * channels * 2 : own;
}
/** The most memory the HEIC library may take. Its files can hold a larger picture inside than the outside says; the library then fails instead of the server. */
export const HEIC_MEMORY = { most: 200_000_000 };
const LONG = 2000, OUT_PIXELS = 3_000_000, WORK_PIXELS = 12_000_000, OUT_BYTES = 1_300_000; export const MIN_SIDE = 400;
const PROGRAM = /photoshop|snapseed|picsart|canva\.com|GIMP \d|trainedAlgorithmicMedia|midjourney|stable.diffusion/i;
/** How much smaller: as small as the part that is kept allows, so that a small document in a large photograph keeps its detail. */
const scale = (W: number, H: number, c: Cut | null): number => { const w = W * (c?.w ?? 1), h = H * (c?.h ?? 1); return Math.min(1, LONG / Math.max(w, h), Math.sqrt(OUT_PIXELS / (w * h)), Math.sqrt(WORK_PIXELS / (W * H))); };
sharp.cache(false); sharp.concurrency(1);

interface Raw { data: Buffer; width: number; height: number; full: { width: number; height: number } }
type Plane = { width: number; height: number; stride: number; data: Uint8Array };
type Heif = { HeifDecoder: new () => { decode(b: Uint8Array): Array<{ handle: unknown; get_width(): number; get_height(): number }>; free?(): void }; heif_image_handle_is_primary_image(h: unknown): number | boolean; heif_js_decode_image2(h: unknown, s: unknown, c: unknown): { image: unknown; channels?: Plane[] } | null; heif_image_release(i: unknown): void; heif_colorspace: Record<string, unknown>; heif_chroma: Record<string, unknown>; ready?: Promise<unknown> };
/** HEIC, as iPhones and some Samsung phones save it. The library already turns it upright. The colour parts are averaged down directly, so the full picture never exists as colours in memory. */
async function heic(b: Uint8Array, cut: Cut | null): Promise<Raw | PictureProblem> {
  const M = WebAssembly.Memory.prototype, grow = M.grow; let full = false; M.grow = function (this: WebAssembly.Memory, n: number): number { if (this.buffer.byteLength + n * 65_536 > HEIC_MEMORY.most) { full = true; throw new RangeError('memory'); } return grow.call(this, n); };
  try { const r = await openHeic(b, cut); return r === 'corrupt' && full ? 'too_large' : r; } catch (e) { if (full) return 'too_large'; throw e; } finally { M.grow = grow; }
}
async function openHeic(b: Uint8Array, cut: Cut | null): Promise<Raw | PictureProblem> {
  const req = createRequire(import.meta.url), dir = join(dirname(req.resolve('libheif-js/package.json')), 'libheif-wasm'), lib = (req(join(dir, 'libheif.js')) as (o: object) => Heif)({ wasmBinary: readFileSync(join(dir, 'libheif.wasm')), print() {}, printErr() {} }); if (lib.ready) await lib.ready;
  const list = new lib.HeifDecoder().decode(b); if (!list.length) return 'corrupt'; const one = list.find((i) => lib.heif_image_handle_is_primary_image(i.handle)) ?? list[0]!, W = one.get_width(), H = one.get_height();
  if (!(W > 0 && H > 0)) return 'corrupt'; if (W * H > PIXELS.heic) return 'too_large';
  const d = lib.heif_js_decode_image2(one.handle, lib.heif_colorspace.heif_colorspace_YCbCr, lib.heif_chroma.heif_chroma_420), [Y, U, V] = d?.channels ?? []; if (!d || !Y || !U || !V) return 'corrupt';
  const k = scale(W, H, cut), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
  const wide = Y.stride >= Y.width * 2; // ten bits in two bytes
  const shrink = (p: Plane): Uint8Array => {
    const out = new Uint8Array(w * h); for (let y = 0; y < h; y++) { const y0 = Math.floor(y * p.height / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * p.height / h)); for (let x = 0; x < w; x++) { const x0 = Math.floor(x * p.width / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * p.width / w)); let s = 0; for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) s += wide ? (p.data[j * p.stride + i * 2]! | p.data[j * p.stride + i * 2 + 1]! << 8) >> 2 : p.data[j * p.stride + i]!; out[y * w + x] = s / ((y1 - y0) * (x1 - x0)); } } return out;
  };
  const a = shrink(Y), u = shrink(U), v = shrink(V), data = Buffer.alloc(w * h * 3), c = (n: number) => (n < 0 ? 0 : n > 255 ? 255 : n); lib.heif_image_release(d.image);
  for (let i = 0; i < w * h; i++) { const l = a[i]!, p = u[i]! - 128, q = v[i]! - 128; data[i * 3] = c(l + 1.402 * q); data[i * 3 + 1] = c(l - 0.344136 * p - 0.714136 * q); data[i * 3 + 2] = c(l + 1.772 * p); }
  return { data, width: w, height: h, full: { width: W, height: H } };
}

/** What may make a document hard to read. Hints for the member, who decides whether to use the picture anyway. */
async function issuesOf(jpeg: Buffer, short: number): Promise<PictureIssue[]> {
  const { data, info } = await sharp(jpeg).greyscale().resize({ width: 1000, height: 1000, fit: 'inside', withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true }), w = info.width, h = info.height, out: PictureIssue[] = [];
  let sum = 0, hot = 0; for (const l of data) { sum += l; if (l > 250) hot++; }
  // The sharpest quarter of small areas: a plain table around the document must not make a sharp document look blurred.
  const cell = 40, sharpness: number[] = []; for (let Y = 1; Y + cell < h; Y += cell) for (let X = 1; X + cell < w; X += cell) { let e = 0; for (let y = Y; y < Y + cell; y++) for (let x = X; x < X + cell; x++) { const o = y * w + x; e += Math.abs(4 * data[o]! - data[o - 1]! - data[o + 1]! - data[o - w]! - data[o + w]!); } sharpness.push(e / (cell * cell)); }
  sharpness.sort((a, b) => b - a); const top = sharpness.slice(0, Math.max(1, sharpness.length >> 2)), mean = top.reduce((a, b) => a + b, 0) / top.length;
  if (short < 700) out.push('small'); if (mean < BLUR) out.push('blurry'); if (sum / data.length < 60) out.push('dark'); if (hot / data.length > 0.12) out.push('glare'); return out;
}
export const BLUR = 9;

export async function prepare(b: Uint8Array, how: { turns?: number; cut?: Cut | null } = {}): Promise<Prepared> {
  const kind = pictureKind(b); if (!kind) return { ok: false, problem: 'unsupported' }; const file = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  const program = PROGRAM.test(file.toString('latin1', 0, 262_144)) || PROGRAM.test(file.toString('latin1', Math.max(0, file.length - 65_536)));
  const turns = ((how.turns ?? 0) % 4 + 4) % 4, seenAs = how.cut && turns % 2 ? { x: 0, y: 0, w: how.cut.h, h: how.cut.w } : how.cut ?? null; // the cut is drawn on the turned picture
  try {
    let img: Sharp, W: number, H: number, w: number, h: number, upright = false;
    if (kind === 'heic') { const r = await heic(b, seenAs); if (typeof r === 'string') return { ok: false, problem: r }; ({ width: W, height: H } = r.full); ({ width: w, height: h } = r); img = sharp(r.data, { raw: { width: w, height: h, channels: 3 } }); }
    else {
      const open = { failOn: 'error', limitInputPixels: false, sequentialRead: true } as const, m = await sharp(file, open).metadata(); if (m.format !== kind || !m.width || !m.height) return { ok: false, problem: 'corrupt' }; // only the header was read so far
      if (m.width * m.height > PIXELS[kind] || (m.pages ?? 1) > 1) return { ok: false, problem: (m.pages ?? 1) > 1 ? 'unsupported' : 'too_large' }; if (heldWhole(kind, file, m) > HELD) return { ok: false, problem: 'too_large' };
      const side = (m.orientation ?? 1) >= 5; upright = (m.orientation ?? 1) !== 1; [W, H] = side ? [m.height, m.width] : [m.width, m.height];
      const k = scale(W, H, seenAs); w = Math.max(1, Math.round(W * k)); h = Math.max(1, Math.round(H * k));
      const r = await sharp(file, { ...open, limitInputPixels: PIXELS[kind] }).autoOrient().flatten({ background: '#fff' }).toColourspace('srgb').resize(w, h, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true }); w = r.info.width; h = r.info.height; img = sharp(r.data, { raw: { width: w, height: h, channels: r.info.channels as 1 | 3 } });
    }
    const smaller = w * h < W * H; if (turns) { const r = await img.rotate(turns * 90).raw().toBuffer({ resolveWithObject: true }); w = r.info.width; h = r.info.height; img = sharp(r.data, { raw: { width: w, height: h, channels: r.info.channels as 1 | 3 } }); }
    if (how.cut) { const c = how.cut, left = Math.min(w - 1, Math.max(0, Math.round(c.x * w))), top = Math.min(h - 1, Math.max(0, Math.round(c.y * h))), width = Math.min(w - left, Math.max(1, Math.round(c.w * w))), height = Math.min(h - top, Math.max(1, Math.round(c.h * h))), r = await img.extract({ left, top, width, height }).raw().toBuffer({ resolveWithObject: true }); w = r.info.width; h = r.info.height; img = sharp(r.data, { raw: { width: w, height: h, channels: r.info.channels as 1 | 3 } }); }
    if (Math.min(w, h) < MIN_SIDE) return { ok: false, problem: 'too_small' };
    let jpeg = Buffer.alloc(0); for (const q of [90, 82, 72, 60, 45]) { jpeg = await img.clone().toColourspace('srgb').jpeg({ quality: q }).toBuffer(); if (jpeg.length <= OUT_BYTES) break; } if (jpeg.length > OUT_BYTES) return { ok: false, problem: 'too_large' };
    return { ok: true, jpeg, kind, from: { width: W, height: H }, width: w, height: h, upright, smaller, program, issues: await issuesOf(jpeg, Math.min(w, h)) };
  } catch { return { ok: false, problem: 'corrupt' }; }
}
