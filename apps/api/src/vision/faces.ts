// Face detection and 1:1 comparison, run locally. Models: YuNet (MIT) finds a face and five points; SFace (Apache-2.0) turns one aligned face into 128 numbers.
// Used only to compare one person's own images with each other. It never searches other members, and it never estimates gender, age, ethnicity or anything else.
// Pure functions over pixels: no files, network or database. The numbers of a face never leave the process that computed them.
import * as ort from 'onnxruntime-web';
import jpeg from 'jpeg-js';
import { jpegSize, MAX_PIXELS } from './size.ts';

export interface Pixels { width: number; height: number; data: Uint8Array } // RGBA
export type Point = [number, number];
export interface Face { x: number; y: number; w: number; h: number; score: number; points: [Point, Point, Point, Point, Point] } // eye on the image's left, eye on its right, nose, mouth left, mouth right

export function decode(b: Uint8Array): Pixels | null {
  const s = jpegSize(b); if (!s || s.width < 64 || s.height < 64 || s.width * s.height > MAX_PIXELS) return null;
  try { const p = jpeg.decode(b, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 4.1, maxMemoryUsageInMB: 96, tolerantDecoding: false }); return { width: p.width, height: p.height, data: p.data }; } catch { return null; }
}

const SIDE = 320; // the detector's fixed input (the published model has 640; see models/README.md)
/** One bilinear sample of channel c (0 = red). Outside the picture is black. */
function sample(p: Pixels, x: number, y: number, c: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0; let v = 0;
  for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const xx = x0 + i, yy = y0 + j; if (xx < 0 || yy < 0 || xx >= p.width || yy >= p.height) continue; v += p.data[(yy * p.width + xx) * 4 + c]! * (i ? fx : 1 - fx) * (j ? fy : 1 - fy); }
  return v;
}
const iou = (a: Face, b: Face): number => { const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y); if (w <= 0 || h <= 0) return 0; const i = w * h; return i / (a.w * a.h + b.w * b.h - i); };
// The five places SFace expects the points at, in a 112 x 112 picture.
const REF: Point[] = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

export class FaceEngine {
  private readonly det: ort.InferenceSession; private readonly rec: ort.InferenceSession;
  private constructor(det: ort.InferenceSession, rec: ort.InferenceSession) { this.det = det; this.rec = rec; }
  static async load(detector: Uint8Array, recognizer: Uint8Array): Promise<FaceEngine> {
    ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
    const o = { executionProviders: ['wasm'], logSeverityLevel: 3 as const, enableCpuMemArena: false, enableMemPattern: false };
    return new FaceEngine(await ort.InferenceSession.create(detector, o), await ort.InferenceSession.create(recognizer, o));
  }

  async detect(p: Pixels, minScore = 0.7): Promise<Face[]> {
    const k = SIDE / Math.max(p.width, p.height), n = SIDE * SIDE, input = new Float32Array(3 * n), w = Math.round(p.width * k), h = Math.round(p.height * k);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) input[(2 - c) * n + y * SIDE + x] = sample(p, (x + 0.5) / k - 0.5, (y + 0.5) / k - 0.5, c); // blue first
    const out = await this.det.run({ [this.det.inputNames[0]!]: new ort.Tensor('float32', input, [1, 3, SIDE, SIDE]) }), found: Face[] = [];
    for (const s of [8, 16, 32]) {
      const cols = SIDE / s, at = (name: string) => out[`${name}_${s}`]!.data as Float32Array, cls = at('cls'), obj = at('obj'), box = at('bbox'), kps = at('kps');
      for (let i = 0; i < cls.length; i++) {
        const score = Math.sqrt(Math.min(1, Math.max(0, cls[i]!)) * Math.min(1, Math.max(0, obj[i]!))); if (score < minScore) continue;
        const col = i % cols, row = Math.floor(i / cols), cx = (col + box[i * 4]!) * s, cy = (row + box[i * 4 + 1]!) * s, bw = Math.exp(box[i * 4 + 2]!) * s, bh = Math.exp(box[i * 4 + 3]!) * s;
        const points = [0, 1, 2, 3, 4].map((j) => [((kps[i * 10 + j * 2]! + col) * s) / k, ((kps[i * 10 + j * 2 + 1]! + row) * s) / k]) as Face['points'];
        found.push({ x: (cx - bw / 2) / k, y: (cy - bh / 2) / k, w: bw / k, h: bh / k, score, points });
      }
    }
    found.sort((a, b) => b.score - a.score); const keep: Face[] = [];
    for (const f of found) if (keep.every((g) => iou(f, g) < 0.3)) keep.push(f);
    return keep;
  }

  /** 128 numbers for one face, length 1. Kept in memory only. */
  async embed(p: Pixels, f: Face): Promise<Float32Array> {
    // Least-squares similarity (turn, scale, move) that puts the five points on REF, inverted to look up source pixels.
    let mx = 0, my = 0, rx = 0, ry = 0; for (let i = 0; i < 5; i++) { mx += f.points[i]![0] / 5; my += f.points[i]![1] / 5; rx += REF[i]![0] / 5; ry += REF[i]![1] / 5; }
    let a = 0, b = 0, d = 0; for (let i = 0; i < 5; i++) { const sx = f.points[i]![0] - mx, sy = f.points[i]![1] - my, tx = REF[i]![0] - rx, ty = REF[i]![1] - ry; a += sx * tx + sy * ty; b += sx * ty - sy * tx; d += sx * sx + sy * sy; }
    a /= d; b /= d; const q = a * a + b * b, N = 112, x = new Float32Array(3 * N * N);
    for (let v = 0; v < N; v++) for (let u = 0; u < N; u++) { const dx = u - rx, dy = v - ry, X = (a * dx + b * dy) / q + mx, Y = (-b * dx + a * dy) / q + my; for (let c = 0; c < 3; c++) x[c * N * N + v * N + u] = sample(p, X, Y, c); }
    const out = await this.rec.run({ [this.rec.inputNames[0]!]: new ort.Tensor('float32', x, [1, 3, N, N]) }), e = Float32Array.from(out[this.rec.outputNames[0]!]!.data as Float32Array);
    let s = 0; for (const t of e) s += t * t; s = Math.sqrt(s) || 1; return e.map((t) => t / s);
  }
}
export const similarity = (a: Float32Array, b: Float32Array): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };

/** Where the head points, from the five points, after undoing any tilt. `yaw`: how far the nose sits from the middle between the eyes, in eye distances (positive = towards the image's right).
 *  A photograph that is tilted or bent moves all points together, so its nose stays in the middle: only a head with depth changes this number. */
export function pose(f: Face): { yaw: number; eyes: number } {
  const [l, r, n] = f.points, dx = r[0] - l[0], dy = r[1] - l[1], e = Math.hypot(dx, dy) || 1, cx = (l[0] + r[0]) / 2, cy = (l[1] + r[1]) / 2;
  return { yaw: ((n[0] - cx) * dx + (n[1] - cy) * dy) / (e * e), eyes: e };
}
/** Mean brightness, spread and sharpness of the face area. Cheap signs of a picture nobody could compare. */
export function quality(p: Pixels, f: Face): { light: number; contrast: number; sharp: number } {
  const x0 = Math.max(1, Math.floor(f.x)), y0 = Math.max(1, Math.floor(f.y)), x1 = Math.min(p.width - 2, Math.ceil(f.x + f.w)), y1 = Math.min(p.height - 2, Math.ceil(f.y + f.h)), g = (x: number, y: number) => { const i = (y * p.width + x) * 4; return 0.299 * p.data[i]! + 0.587 * p.data[i + 1]! + 0.114 * p.data[i + 2]!; };
  let n = 0, s = 0, s2 = 0, e = 0; for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) { const v = g(x, y); n++; s += v; s2 += v * v; e += Math.abs(4 * v - g(x - 1, y) - g(x + 1, y) - g(x, y - 1) - g(x, y + 1)); }
  if (!n) return { light: 0, contrast: 0, sharp: 0 }; const m = s / n; return { light: m, contrast: Math.sqrt(Math.max(0, s2 / n - m * m)), sharp: e / n };
}
/** Small areas of one face compared with each other, never with a "normal" face: skin tone cancels out. Limits measured in docs/TRUST_CHECKS.md. */
export function covering(p: Pixels, f: Face): { covered: 'eyes' | 'mouth' | null; glare: boolean } {
  const [l, r, , ml, mr] = f.points, e = Math.hypot(r[0] - l[0], r[1] - l[1]) || 1, ax = (r[0] - l[0]) / e, ay = (r[1] - l[1]) / e, N = 14;
  const area = (cx: number, cy: number, rw: number, rh: number) => { let n = 0, s = 0, s2 = 0, hot = 0; for (let j = -N; j <= N; j++) for (let i = -N; i <= N; i++) { const u = (i / N) * rw * e, v = (j / N) * rh * e, x = Math.round(cx + u * ax - v * ay), y = Math.round(cy + u * ay + v * ax); if (x < 0 || y < 0 || x >= p.width || y >= p.height) continue; const o = (y * p.width + x) * 4, g = 0.299 * p.data[o]! + 0.587 * p.data[o + 1]! + 0.114 * p.data[o + 2]!; n++; s += g; s2 += g * g; if (g > 240) hot++; } n ||= 1; const m = s / n; return { m, sd: Math.sqrt(Math.max(0, s2 / n - m * m)), hot: hot / n }; };
  const el = area(l[0], l[1], 0.2, 0.12), er = area(r[0], r[1], 0.2, 0.12), cl = area((l[0] + ml[0]) / 2, (l[1] + ml[1]) / 2, 0.12, 0.12), cr = area((r[0] + mr[0]) / 2, (r[1] + mr[1]) / 2, 0.12, 0.12), mo = area((ml[0] + mr[0]) / 2, (ml[1] + mr[1]) / 2, 0.35, 0.15), cheek = Math.max(8, (cl.m + cr.m) / 2);
  const dark = Math.max(el.m / Math.max(8, cl.m), er.m / Math.max(8, cr.m)) < 0.5 && Math.max(el.sd, er.sd) / cheek < 0.06; // an open or closed eye always has light and dark in it; a dark lens has not
  return { covered: dark ? 'eyes' : mo.sd / Math.max(8, mo.m) < 0.085 ? 'mouth' : null, glare: Math.max(el.hot, er.hot) > 0.08 };
}
/** 64-bit difference hash: finds the same picture after resizing or saving again. Not a face print, and no proof that two accounts are one person. */
export function dhash(p: Pixels): string {
  const g: number[][] = []; for (let y = 0; y < 8; y++) { const row: number[] = []; for (let x = 0; x < 9; x++) { let s = 0, n = 0; for (let j = Math.floor((y * p.height) / 8); j < Math.floor(((y + 1) * p.height) / 8); j += 2) for (let i = Math.floor((x * p.width) / 9); i < Math.floor(((x + 1) * p.width) / 9); i += 2) { const o = (j * p.width + i) * 4; s += p.data[o]! + p.data[o + 1]! + p.data[o + 2]!; n++; } row.push(s / (n || 1)); } g.push(row); }
  let h = ''; for (const r of g) { let v = 0; for (let x = 0; x < 8; x++) v = (v << 1) | (r[x]! > r[x + 1]! ? 1 : 0); h += v.toString(16).padStart(2, '0'); } return h;
}
