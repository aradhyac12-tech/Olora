// A tiny made-up app file: a zip with only a manifest inside. Enough to test what the upload form reads; no phone could install it.
import { deflateRawSync } from 'node:zlib';
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }, u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
export function makeApk({ pack, build, version, size = 1_100_000 }) {
  const words = ['versionCode', 'versionName', 'package', 'manifest', pack, version], data = [], at = []; let n = 0;
  for (const w of words) { const b = Buffer.concat([u16(w.length), Buffer.from(w, 'utf16le'), u16(0)]); at.push(u32(n)); data.push(b); n += b.length; } while (n % 4) { data.push(Buffer.alloc(1)); n++; }
  const pool = Buffer.concat([u16(1), u16(28), u32(28 + at.length * 4 + n), u32(words.length), u32(0), u32(0), u32(28 + at.length * 4), u32(0), ...at, ...data]), ids = Buffer.concat([u16(0x180), u16(8), u32(16), u32(0x0101021b), u32(0x0101021c)]);
  const attr = (name, raw, type, val) => Buffer.concat([u32(0xffffffff), u32(name), u32(raw), u16(8), Buffer.from([0, type]), u32(val)]), list = [attr(0, 0xffffffff, 0x10, build), attr(1, 5, 3, 5), attr(2, 4, 3, 4)];
  const first = Buffer.concat([u16(0x102), u16(16), u32(36 + 60), u32(1), u32(0xffffffff), u32(0xffffffff), u32(3), u16(20), u16(20), u16(3), u16(0), u16(0), u16(0), ...list]), xml = Buffer.concat([u16(3), u16(8), u32(8 + pool.length + ids.length + first.length), pool, ids, first]);
  const name = Buffer.from('AndroidManifest.xml'), z = deflateRawSync(xml), head = Buffer.concat([Buffer.from('504b0304', 'hex'), u16(20), u16(0), u16(8), u32(0), u32(0), u32(z.length), u32(xml.length), u16(name.length), u16(0), name, z]), pad = Buffer.alloc(Math.max(0, size - head.length)), dir = Buffer.concat([Buffer.from('504b0102', 'hex'), u16(20), u16(20), u16(0), u16(8), u32(0), u32(0), u32(z.length), u32(xml.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(0), name]);
  return Buffer.concat([head, pad, dir, Buffer.from('504b0506', 'hex'), u32(0), u16(1), u16(1), u32(dir.length), u32(head.length + pad.length), u16(0)]);
}
