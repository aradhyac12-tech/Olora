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
/** Signs it the way Android's tools do (APK Signature Scheme v2, RSA with SHA-512, as APKForge does with its 4096-bit key). `extra` puts something foreign into the signing block. */
export async function signApk(apk, certificate, key, { extra = false } = {}) {
  const { createHash, createPublicKey, sign, X509Certificate } = await import('node:crypto'), sum = (...b) => { const h = createHash('sha512'); b.forEach((x) => h.update(x)); return h.digest(); }, len = (b) => Buffer.concat([u32(b.length), b]), u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const end = apk.length - 22, dir = apk.readUInt32LE(end + 16), parts = [apk.subarray(0, dir), apk.subarray(dir, end), apk.subarray(end)], all = []; for (const p of parts) for (let i = 0; i < p.length; i += 1 << 20) { const c = p.subarray(i, i + (1 << 20)); all.push(sum(Buffer.from([0xa5]), u32(c.length), c)); }
  const id = u32(0x0104), digest = sum(Buffer.from([0x5a]), u32(all.length), ...all), data = Buffer.concat([len(len(Buffer.concat([id, len(digest)]))), len(len(certificate)), len(Buffer.alloc(0))]), spki = new X509Certificate(certificate).publicKey.export({ type: 'spki', format: 'der' });
  const signer = Buffer.concat([len(data), len(len(Buffer.concat([id, len(sign('sha512', data, key))]))), len(spki)]), value = len(len(signer)), pair = (i, v) => Buffer.concat([u64(v.length + 4), u32(i), v]), pairs = Buffer.concat([pair(0x7109871a, value), ...(extra ? [pair(0xf05368c0, Buffer.alloc(8))] : [])]);
  const size = pairs.length + 24, block = Buffer.concat([u64(size), pairs, u64(size), Buffer.from('APK Sig Block 42')]), tail = Buffer.from(parts[2]); tail.writeUInt32LE(dir + block.length, 16); return Buffer.concat([parts[0], block, parts[1], tail]);
}
