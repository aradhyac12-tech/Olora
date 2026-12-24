// Test pictures of a turning head. From one front portrait, each point gets a depth (an egg-shaped head and a nose), the head is rotated and seen again: the nose moves against the eyes, as on a real person.
// `flat` gives the attack instead: a printed photograph turned in the hand, where every point lies in one plane.
import jpeg from 'jpeg-js';
import { decode, type Face, type Pixels } from '../../src/vision/faces.ts';
export const encode = (p: Pixels, q = 85): Buffer => Buffer.from(jpeg.encode({ width: p.width, height: p.height, data: Buffer.from(p.data) }, q).data);
export interface View { yaw?: number; zoom?: number; flat?: boolean; dim?: number; w?: number; h?: number; noise?: number }
export function view(src: Pixels, f: Face, v: View = {}): Pixels {
  const w = v.w ?? 480, h = v.h ?? 640, t = ((v.yaw ?? 0) * Math.PI) / 180, [l, r, n] = f.points, e = Math.hypot(r[0] - l[0], r[1] - l[1]), cx = (l[0] + r[0]) / 2, cy = n[1], k = (w * 0.17 * (v.zoom ?? 1)) / e, out = new Uint8Array(w * h * 4), cos = Math.cos(t), sin = Math.sin(t);
  const depth = (x: number, y: number): number => { if (v.flat) return 0; const a = x / (1.25 * e), b = (y + 0.1 * e) / (1.9 * e), q = 1 - a * a - b * b, head = q > 0 ? 1.15 * e * Math.sqrt(q) : 0, g = Math.exp(-((x / (0.17 * e)) ** 2) - ((y / (0.3 * e)) ** 2)); return head + 0.35 * e * g; };
  const z0 = v.flat ? 0 : 1.0 * e; // turning about the neck, not the nose
  for (let Y = 0; Y < h; Y++) for (let X = 0; X < w; X++) {
    const ux = (X - w / 2) / k, uy = (Y - h * 0.5) / k; let x = ux / cos; for (let i = 0; i < 12; i++) x += (ux - (x * cos + (depth(x, uy) - z0) * sin)) * 0.6; // inverse of the view, by steps
    const sx = Math.round(cx + x), sy = Math.round(cy + uy), o = (Y * w + X) * 4, inside = sx >= 0 && sy >= 0 && sx < src.width && sy < src.height, s = inside ? (sy * src.width + sx) * 4 : 0, d = v.dim ?? 1, no = ((X * 7919 + Y * 104729 + (v.noise ?? 0) * 31) % 5) - 2;
    for (let c = 0; c < 3; c++) out[o + c] = Math.max(0, Math.min(255, (inside ? src.data[s + c]! : 128) * d + no)); out[o + 3] = 255;
  }
  return { width: w, height: h, data: out };
}
export const load = (b: Uint8Array): Pixels => { const p = decode(b); if (!p) throw new Error('fixture'); return p; };
export type Worn = 'clear' | 'glare' | 'dark' | 'mask';
/** Draws something on a face. Drawn, not real: it shows how the rules react, not how every pair of glasses behaves. */
export function dress(p: Pixels, f: Face, k: Worn): Pixels {
  const out = new Uint8Array(p.data), [l, r, n, ml, mr] = f.points, e = Math.hypot(r[0] - l[0], r[1] - l[1]), my = (ml[1] + mr[1]) / 2, put = (x: number, y: number, c: number[], a: number) => { const o = (y * p.width + x) * 4; for (let i = 0; i < 3; i++) out[o + i] = out[o + i]! * (1 - a) + c[i]! * a; };
  for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) {
    if (k === 'mask') { if (y > n[1] - 0.15 * e && y < my + 0.9 * e && x > f.x && x < f.x + f.w) put(x, y, [150, 190, 215], 0.97); continue; }
    for (const c of [l, r]) { const d = Math.hypot((x - c[0]) / (0.42 * e), (y - c[1] - 0.04 * e) / (0.32 * e)); if (d >= 1) continue; if (k === 'dark') put(x, y, [18, 18, 22], 0.94); else if (d > 0.88) put(x, y, [30, 25, 25], 0.95); else if (k === 'glare' && Math.abs(x - c[0] + (y - c[1]) * 0.6) < 0.14 * e) put(x, y, [255, 255, 255], 0.85); }
  }
  return { ...p, data: out };
}
/** Smoothing, as strong beauty filters do. */
export function soften(p: Pixels, rad: number): Pixels {
  const out = new Uint8Array(p.data); for (let y = 0; y < p.height; y++) for (let x = 0; x < p.width; x++) for (let c = 0; c < 3; c++) { let s = 0, n = 0; for (let j = -rad; j <= rad; j++) for (let i = -rad; i <= rad; i++) { const X = x + i, Y = y + j; if (X < 0 || Y < 0 || X >= p.width || Y >= p.height) continue; s += p.data[(Y * p.width + X) * 4 + c]!; n++; } out[(y * p.width + x) * 4 + c] = s / n; }
  return { ...p, data: out };
}
