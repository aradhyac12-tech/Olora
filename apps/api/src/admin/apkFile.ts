// Reads an Android app file and proves who signed it. Nothing that arrives from outside is believed before that.
//  - APK Signature Scheme v2 (source.android.com/docs/security/features/apksigning/v2): every byte of the file outside the signing block is covered.
//  - Only the key in android-signing.json counts. It lives in APKForge, so a file that passes was built and signed there and not changed since.
import { constants, createHash, createPublicKey, verify, X509Certificate } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

export interface ApkInfo { pack: string; build: number; version: string; certificate: string }
export type ApkRead = { ok: true; apk: ApkInfo } | { ok: false; why: 'not_an_app' | 'not_signed' | 'other_signature' | 'changed_after_signing' };
class Bad extends Error { readonly why: Exclude<ApkRead, { ok: true }>['why']; constructor(why: Bad['why']) { super(why); this.why = why; } }

const sum = (hash: string, ...b: Uint8Array[]): Buffer => { const h = createHash(hash); for (const x of b) h.update(x); return h.digest(); }, u32 = (n: number): Buffer => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
/** Pieces that each start with their length. */
function pieces(b: Buffer): Buffer[] { const out: Buffer[] = []; let p = 0; while (p < b.length) { const n = b.readUInt32LE(p); if (p + 4 + n > b.length) throw new Bad('not_signed'); out.push(b.subarray(p + 4, p + 4 + n)); p += 4 + n; } return out; }
/** The first piece and what follows it. */
function first(b: Buffer): [Buffer, Buffer] { const n = b.readUInt32LE(0); if (4 + n > b.length) throw new Bad('not_signed'); return [b.subarray(4, 4 + n), b.subarray(4 + n)]; }

function layout(f: Buffer): { end: number; dir: number; dirSize: number; block: number; signed: Buffer } {
  let end = f.length - 22; const stop = Math.max(0, f.length - 65_557); while (end >= stop && !(f.readUInt32LE(end) === 0x06054b50 && end + 22 + f.readUInt16LE(end + 20) === f.length)) end--; if (end < stop) throw new Bad('not_an_app');
  const dirSize = f.readUInt32LE(end + 12), dir = f.readUInt32LE(end + 16); if (dir + dirSize !== end) throw new Bad('not_an_app');
  if (dir < 32 || f.toString('latin1', dir - 16, dir) !== 'APK Sig Block 42') throw new Bad('not_signed');
  const size = Number(f.readBigUInt64LE(dir - 24)), block = dir - size - 8; if (size < 24 || block < 0 || Number(f.readBigUInt64LE(block)) !== size) throw new Bad('not_signed');
  let signed: Buffer | null = null;
  for (let p = block + 8; p < dir - 24;) { const n = Number(f.readBigUInt64LE(p)), id = f.readUInt32LE(p + 8); if (n < 4 || p + 8 + n > dir - 24) throw new Bad('not_signed');
    if (id === 0x7109871a && !signed) signed = f.subarray(p + 12, p + 8 + n); else if (id !== 0x42726577 && id !== 0x504b4453) throw new Bad('changed_after_signing'); // padding and the build tool's list of libraries. The block itself is not covered by the signature, so nothing else may stand in it.
    p += 8 + n; }
  if (!signed) throw new Bad('not_signed'); return { end, dir, dirSize, block, signed };
}
const WAYS: Record<number, { hash: string; pss?: number }> = { 0x0101: { hash: 'sha256', pss: 32 }, 0x0103: { hash: 'sha256' }, 0x0201: { hash: 'sha256' }, 0x0102: { hash: 'sha512', pss: 64 }, 0x0104: { hash: 'sha512' }, 0x0202: { hash: 'sha512' } }; // RSA keys over 3072 bits, such as ours, use SHA-512
function contents(f: Buffer, l: ReturnType<typeof layout>, hash: string): Buffer {
  const tail = Buffer.from(f.subarray(l.end)); tail.writeUInt32LE(l.block, 16); // signed as if the block were not there
  const all: Buffer[] = []; for (const part of [f.subarray(0, l.block), f.subarray(l.dir, l.end), tail]) for (let p = 0; p < part.length; p += 1 << 20) { const c = part.subarray(p, p + (1 << 20)); all.push(sum(hash, Buffer.from([0xa5]), u32(c.length), c)); }
  return sum(hash, Buffer.from([0x5a]), u32(all.length), ...all);
}
function signer(f: Buffer, allowed: string[]): string {
  const l = layout(f), signers = pieces(first(l.signed)[0]); if (signers.length !== 1) throw new Bad('other_signature');
  const [data, afterData] = first(signers[0]!), [signatures, afterSignatures] = first(afterData), [key] = first(afterSignatures), [digests, afterDigests] = first(data), [certs] = first(afterDigests);
  const cert = pieces(certs)[0]; if (!cert) throw new Bad('not_signed'); const print = createHash('sha256').update(cert).digest('hex').toUpperCase(); if (!allowed.includes(print)) throw new Bad('other_signature');
  if (!(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' }) as Buffer).equals(key)) throw new Bad('other_signature');
  const s = pieces(signatures).map((x) => ({ id: x.readUInt32LE(0), sig: first(x.subarray(4))[0] })).find((x) => WAYS[x.id]); if (!s) throw new Bad('not_signed'); const way = WAYS[s.id]!, pub = createPublicKey({ key, type: 'spki', format: 'der' });
  if (!verify(way.hash, data, way.pss ? { key: pub, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: way.pss } : pub, s.sig)) throw new Bad('other_signature');
  const d = pieces(digests).map((x) => ({ id: x.readUInt32LE(0), value: first(x.subarray(4))[0] })).find((x) => x.id === s.id); if (!d || !d.value.equals(contents(f, l, way.hash))) throw new Bad('changed_after_signing');
  return print;
}
/** Package, build number and version from the compiled manifest. */
function manifest(f: Buffer): { pack: string; build: number; version: string } {
  const l = layout(f); let xml: Buffer | null = null;
  for (let p = l.dir; p + 46 <= l.end;) { if (f.readUInt32LE(p) !== 0x02014b50) throw new Bad('not_an_app'); const n = f.readUInt16LE(p + 28);
    if (f.toString('utf8', p + 46, p + 46 + n) === 'AndroidManifest.xml') { if (xml) throw new Bad('not_an_app'); const at = f.readUInt32LE(p + 42), from = at + 30 + f.readUInt16LE(at + 26) + f.readUInt16LE(at + 28), raw = f.subarray(from, from + f.readUInt32LE(p + 20)); xml = f.readUInt16LE(p + 10) === 0 ? raw : inflateRawSync(raw, { maxOutputLength: 4_000_000 }); }
    p += 46 + n + f.readUInt16LE(p + 30) + f.readUInt16LE(p + 32); }
  if (!xml) throw new Bad('not_an_app'); let words: string[] = []; const ids: number[] = [], v = xml;
  const strings = (p: number): string[] => { const n = v.readUInt32LE(p + 8), utf8 = (v.readUInt32LE(p + 16) & 256) !== 0, base = p + v.readUInt32LE(p + 20), at = p + v.readUInt16LE(p + 2); if (n > 20_000) throw new Bad('not_an_app');
    return Array.from({ length: n }, (_, i) => { let o = base + v.readUInt32LE(at + i * 4), len: number; if (utf8) { o += v.readUInt8(o) & 128 ? 2 : 1; len = v.readUInt8(o++); if (len & 128) len = ((len & 127) << 8) | v.readUInt8(o++); return v.toString('utf8', o, o + len); } len = v.readUInt16LE(o); return v.toString('utf16le', o + 2, o + 2 + len * 2); }); };
  for (let p = 8; p + 8 <= v.length;) { const kind = v.readUInt16LE(p), size = v.readUInt32LE(p + 4); if (size < 8) break;
    if (kind === 0x0001) words = strings(p); else if (kind === 0x0180) for (let i = p + 8; i < p + size; i += 4) ids.push(v.readUInt32LE(i));
    else if (kind === 0x0102) { const e = p + 16, step = v.readUInt16LE(e + 10), count = v.readUInt16LE(e + 12); let at = e + v.readUInt16LE(e + 8), pack = '', build = 0, version = '';
      for (let k = 0; k < count; k++, at += step) { const name = v.readUInt32LE(at + 4), type = v.readUInt8(at + 15), val = v.readUInt32LE(at + 16); if (ids[name] === 0x0101021b) build = val; else if (ids[name] === 0x0101021c && type === 3) version = words[val] ?? ''; else if (words[name] === 'package') pack = words[val] ?? ''; }
      if (!pack || build < 1) throw new Bad('not_an_app'); return { pack, build, version }; }
    p += size; }
  throw new Bad('not_an_app');
}
/** `allowed`: certificate fingerprints (SHA-256, 64 capital hex digits). */
export function readApk(file: Buffer, allowed: string[]): ApkRead {
  try { const certificate = signer(file, allowed); return { ok: true, apk: { ...manifest(file), certificate } }; } catch (e) { return { ok: false, why: e instanceof Bad ? e.why : 'not_an_app' }; } // anything that does not add up is not read further
}
