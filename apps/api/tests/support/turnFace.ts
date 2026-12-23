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
