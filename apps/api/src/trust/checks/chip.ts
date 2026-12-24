// Passive Authentication of a passport chip (ICAO Doc 9303 parts 10 to 12), on the server only. The phone just carries bytes: nothing it says about them is believed.
//   1. every data group is hashed and compared with the signed list on the chip (EF.SOD);  2. the list's signature is checked with the signer's certificate;
//   3. that certificate must come from the issuing country's own certificate (CSCA), taken from an official master list an administrator loaded.
// This proves that the DATA is genuine and unchanged. It does not prove that the CHIP is the original one: that is Active Authentication, a separate result, which many passports do not support.
// Cancelled signer certificates are refused when the country's list (CRL) was loaded. Not done: Chip Authentication, Terminal Authentication (fingerprints are never read).
import { constants, createHash, createPublicKey, publicDecrypt, verify, X509Certificate, type KeyObject } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { child, children, element, octets, oid, type Der } from './der.ts';
import { readZone, type Zone } from './mrz.ts';

export interface ChipFiles { sod: Buffer; dg1: Buffer; dg2: Buffer; dg14?: Buffer | null; dg15?: Buffer | null; /** The chip's answer to our one-time challenge. */ answer?: Buffer | null }
export type ChipProblem = 'chip_unreadable' | 'hash_mismatch' | 'signature_invalid' | 'unknown_issuer' | 'certificate_expired' | 'certificate_revoked' | 'trust_list_missing' | 'trust_list_outdated' | 'unsupported_algorithm' | 'country_mismatch';
export type ChipVerdict = { ok: true; country: string; original: 'yes' | 'no' | 'not_answered' | 'not_supported'; /** Was a current list of cancelled certificates of this country at hand? */ cancelledChecked: boolean } | { ok: false; reason: ChipProblem };
class Unsupported extends Error {}

const HASH: Record<string, string> = { '1.3.14.3.2.26': 'sha1', '2.16.840.1.101.3.4.2.4': 'sha224', '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512' };
const RSA = '1.2.840.113549.1.1.', EC = '1.2.840.10045.4.', PLAIN = '0.4.0.127.0.7.1.1.4.1.';
const SIGN: Record<string, string> = { [`${RSA}5`]: 'sha1', [`${RSA}14`]: 'sha224', [`${RSA}11`]: 'sha256', [`${RSA}12`]: 'sha384', [`${RSA}13`]: 'sha512', [`${EC}1`]: 'sha1', [`${EC}3.1`]: 'sha224', [`${EC}3.2`]: 'sha256', [`${EC}3.3`]: 'sha384', [`${EC}3.4`]: 'sha512', [`${PLAIN}1`]: 'sha1', [`${PLAIN}2`]: 'sha224', [`${PLAIN}3`]: 'sha256', [`${PLAIN}4`]: 'sha384', [`${PLAIN}5`]: 'sha512' };
const hashOf = (alg: Der): string => { const h = HASH[oid(child(alg, 0))]; if (!h) throw new Unsupported(); return h; };
const digest = (h: string, b: Buffer): Buffer => createHash(h).update(b).digest();

// ------------------------------------------------------------------ signed data (CMS), the envelope of both the chip's list and the master list
interface Signed { type: string; content: Buffer; certs: Buffer[]; signers: Der[] }
function signed(b: Buffer): Signed {
  const info = element(b).der; if (info.tag !== 0x30 || oid(child(info, 0)) !== '1.2.840.113549.1.7.2') throw new Error('der');
  const parts = children(child(child(info, 1, 0xa0), 0, 0x30)), inner = parts[2]!, certs = parts.find((p) => p.tag === 0xa0), signers = parts[parts.length - 1]!; if (inner?.tag !== 0x30 || signers.tag !== 0x31) throw new Error('der');
  return { type: oid(child(inner, 0)), content: octets(child(child(inner, 1, 0xa0), 0)), certs: certs ? children(certs).filter((c) => c.tag === 0x30).map((c) => Buffer.from(c.raw)) : [], signers: children(signers) };
}
/** True, false, or Unsupported. */
function signatureOk(s: Signed, signer: Der, key: KeyObject): boolean {
  const p = children(signer), hash = hashOf(p[2]!), attrs = p[3]!.tag === 0xa0 ? p[3]! : null, alg = p[attrs ? 4 : 3]!, sig = octets(p[attrs ? 5 : 4]!); let data = s.content;
  if (attrs) { // what is signed is a list of attributes; one of them is the hash of the content
    const list = children(attrs), value = (o: string): Der | null => { const a = list.find((x) => oid(child(x, 0)) === o); return a ? child(child(a, 1, 0x31), 0) : null; };
    const md = value('1.2.840.113549.1.9.4'), ct = value('1.2.840.113549.1.9.3'); if (!md || !octets(md).equals(digest(hash, s.content))) return false; if (ct && oid(ct) !== s.type) return false;
    data = Buffer.from(attrs.raw); data[0] = 0x31;
  }
  return algorithmOk(alg, hash, data, key, sig);
}
function algorithmOk(alg: Der, hash: string | null, data: Buffer, key: KeyObject, sig: Buffer): boolean {
  const id = oid(child(alg, 0));
  if (id === `${RSA}10`) { // RSASSA-PSS names its own hashes
    const params = children(alg)[1], q = params ? children(params) : [], h0 = q.find((x) => x.tag === 0xa0), m0 = q.find((x) => x.tag === 0xa1), h = h0 ? hashOf(child(h0, 0)) : 'sha1', m = m0 ? hashOf(child(child(m0, 0), 1)) : 'sha1'; if (h !== m) throw new Unsupported();
    return verify(h, data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_AUTO }, sig);
  }
  const h = id === `${RSA}1` || id === '1.2.840.10045.2.1' ? hash : SIGN[id]; if (!h) throw new Unsupported();
  return verify(h, data, id.startsWith(PLAIN) ? { key, dsaEncoding: 'ieee-p1363' } : key, sig);
}
const keyId = (c: X509Certificate): string => createHash('sha256').update(c.publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
const serialOf = (hex: string): string => hex.toUpperCase().replace(/^0+(?=.)/, '');
const country = (dn: string): string => (/^C=([A-Za-z]{2})\s*$/m.exec(dn)?.[1] ?? '').toUpperCase();
const issuedBy = (c: X509Certificate, parent: X509Certificate): boolean => { try { return c.verify(parent.publicKey); } catch { return false; } };
const within = (c: X509Certificate, t: number): boolean => t >= Date.parse(c.validFrom) && t <= Date.parse(c.validTo);

// ------------------------------------------------------------------ the chip
/** The printed lines as the chip holds them. */
export function chipZone(dg1: Buffer, now: Date): Zone | null {
  try { const top = element(dg1).der; if (top.tag !== 0x61) return null; const t = children(top).find((x) => x.tag === 0x5f1f)!.body.toString('latin1'), n = t.length === 88 ? 44 : t.length === 90 ? 30 : t.length === 72 ? 36 : 0; if (!n) return null; const z = readZone(t.match(new RegExp(`.{${n}}`, 'g'))!.join('\n'), now); return z.ok ? z.zone : null; } catch { return null; }
}
/** The photo inside data group 2: JPEG or JPEG 2000. The headers around it (ISO 19794-5) are skipped, not trusted. */
export function chipPhoto(dg2: Buffer): Buffer | null {
  const at = (hex: string): number => dg2.indexOf(Buffer.from(hex, 'hex')), found = [at('0000000c6a5020200d0a870a'), at('ff4fff51'), at('ffd8ff')].filter((i) => i >= 0).sort((a, b) => a - b); return found.length ? dg2.subarray(found[0]!) : null;
}
/** Country certificates by two-letter code, and how old the list is. */
export interface TrustStore { age: number | null; issuers(country: string): Promise<Buffer[]>; /** By signing key: is this serial number cancelled, and is there a current list at all? */ cancelled(key: string, serial: string): Promise<{ revoked: boolean; current: boolean }> }
export const TRUST_LIST_DAYS = 400;

export async function verifyChip(f: ChipFiles, challenge: Buffer, trust: TrustStore, now: Date): Promise<ChipVerdict> {
  const bad = (reason: ChipProblem): ChipVerdict => ({ ok: false, reason });
  try {
    const exact = (b: Buffer | null | undefined): Buffer | null => (b ? element(b).der.raw : null); // only the element itself is signed, not bytes a reader left behind it
    const top = element(f.sod).der, s = signed(top.tag === 0x77 ? top.body : f.sod), list = element(s.content).der, parts = children(list), h = hashOf(parts[1]!), hashes = new Map(children(parts[2]!).map((x) => [child(x, 0, 0x02).body.reduce((a, v) => a * 256 + v, 0), octets(child(x, 1))]));
    if (s.type !== '2.23.136.1.1.1' && s.type !== '1.2.528.1.1006.1.20.1') return bad('chip_unreadable');
    for (const [n, b] of [[1, exact(f.dg1)], [2, exact(f.dg2)], [14, exact(f.dg14)], [15, exact(f.dg15)]] as const) if (b && !hashes.get(n)?.equals(digest(h, b))) return bad('hash_mismatch');
    const signer = s.signers[0]; if (!signer || !s.certs.length) return bad('unknown_issuer');
    const own: X509Certificate[] = []; for (const c of s.certs) own.push(new X509Certificate(c));
    let by: X509Certificate | null = null, odd = false; for (const c of own) { try { if (signatureOk(s, signer, c.publicKey)) { by = c; break; } } catch { odd = true; } } if (!by) return bad(odd ? 'unsupported_algorithm' : 'signature_invalid');
    // So far everything came from the chip itself, and anyone can make a chip that agrees with itself. Only the country's certificate makes it mean something.
    if (trust.age === null) return bad('trust_list_missing'); if (trust.age > TRUST_LIST_DAYS) return bad('trust_list_outdated');
    const land = country(by.issuer), t = now.getTime(); let parent: X509Certificate | null = null;
    for (const d of await trust.issuers(land)) { let c: X509Certificate; try { c = new X509Certificate(d); } catch { continue; } if (issuedBy(by, c) && within(c, Date.parse(by.validFrom))) { parent = c; break; } }
    if (!parent || by.ca) return bad('unknown_issuer'); if (!within(by, t)) return bad('certificate_expired');
    const gone = await trust.cancelled(keyId(parent), serialOf(by.serialNumber)); if (gone.revoked) return bad('certificate_revoked');
    const original = !hashes.has(15) ? 'not_supported' : !f.dg15 || !f.answer ? 'not_answered' : answered(f.dg15, f.answer, challenge);
    return { ok: true, country: land, original, cancelledChecked: gone.current };
  } catch (e) { return bad(e instanceof Unsupported ? 'unsupported_algorithm' : 'chip_unreadable'); }
}
/** Active Authentication: the chip signs our one-time number with a key that never leaves it. A copied chip cannot. */
function answered(dg15: Buffer, sig: Buffer, challenge: Buffer): 'yes' | 'no' | 'not_answered' {
  try {
    const top = element(dg15).der, key = createPublicKey({ key: Buffer.from(top.tag === 0x6f ? top.body : dg15), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType === 'ec') return ['sha256', 'sha1', 'sha224', 'sha384', 'sha512'].some((h) => verify(h, challenge, { key, dsaEncoding: 'ieee-p1363' }, sig) || verify(h, challenge, key, sig)) ? 'yes' : 'no';
    if (key.asymmetricKeyType !== 'rsa') return 'not_answered';
    const m = publicDecrypt({ key, padding: constants.RSA_NO_PADDING }, sig), end = m[m.length - 1]!, two = end === 0xcc; if (m[0] !== 0x6a || (end !== 0xbc && !two)) return 'no'; // ISO 9796-2 with part of the message inside the signature
    const h = two ? ({ 0x33: 'sha1', 0x34: 'sha256', 0x35: 'sha512', 0x36: 'sha384', 0x38: 'sha224' } as Record<number, string>)[m[m.length - 2]!] : 'sha1'; if (!h) return 'not_answered';
    const size = digest(h, challenge).length, stop = m.length - (two ? 2 : 1) - size; return stop > 1 && digest(h, Buffer.concat([m.subarray(1, stop), challenge])).equals(m.subarray(stop, stop + size)) ? 'yes' : 'no';
  } catch { return 'not_answered'; }
}

// ------------------------------------------------------------------ the list of country certificates
export interface MasterList { signedBy: string; /** SHA-256 of the signer's certificate, for an administrator to compare. */ signer: string; certs: Array<{ country: string; sha256: string; der: Buffer; until: Date }> }
/** Takes the file as the German BSI or ICAO publishes it (.ml, or the .zip around it). The list must be signed, and its signer must belong to a country certificate inside it. Which website the file came from is for the administrator to know. */
export function masterList(file: Buffer): MasterList | null {
  try {
    const s = signed(file.subarray(0, 2).toString('latin1') === 'PK' ? unzip(file) : file); if (s.type !== '2.23.136.1.1.2') return null;
    const all = children(child(element(s.content).der, 1, 0x31)), certs: MasterList['certs'] = [], seen = new Set<string>();
    for (const x of all) { try { const der = Buffer.from(x.raw), c = new X509Certificate(der), land = country(c.subject), sha256 = createHash('sha256').update(der).digest('hex'); if (!land || seen.has(sha256)) continue; seen.add(sha256); certs.push({ country: land, sha256, der, until: new Date(c.validTo) }); } catch { /* one certificate this server cannot read does not spoil the list */ } }
    const by = s.certs.map((d) => new X509Certificate(d)).find((c) => { try { return s.signers.some((x) => signatureOk(s, x, c.publicKey)); } catch { return false; } }); if (!by || certs.length < 5) return null;
    const land = country(by.issuer), root = certs.some((c) => c.country === land && issuedBy(by, new X509Certificate(c.der))); if (!root) return null;
    return { signedBy: land, signer: createHash('sha256').update(by.raw).digest('hex'), certs };
  } catch { return null; }
}
// ------------------------------------------------------------------ cancelled certificates (CRL), signed by the same country certificates
export interface CancelledList { key: string; country: string; issuedAt: Date; nextAt: Date | null; serials: string[] }
const time = (d: Der): Date => { const s = d.body.toString('latin1'), t = d.tag === 0x17 ? `${+s.slice(0, 2) < 50 ? '20' : '19'}${s}` : s, m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?/.exec(t); if (!m) throw new Error('der'); return new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +(m[6] ?? 0))); };
/** Null when the list is not signed by a certificate we already trust. */
export async function cancelledList(b: Buffer, issuers: (country: string) => Promise<Buffer[]>): Promise<CancelledList | null> {
  try {
    const top = element(b).der, [tbs, alg, bits] = children(top), p = children(tbs!), i = p[0]!.tag === 0x02 ? 2 : 1, name = p[i]!, rest = p.slice(i + 1), times = rest.filter((x) => x.tag === 0x17 || x.tag === 0x18), gone = rest.find((x) => x.tag === 0x30);
    const land = children(name).flatMap(children).find((a) => oid(child(a, 0)) === '2.5.4.6'), c2 = land ? child(land, 1).body.toString('latin1').toUpperCase() : ''; if (!/^[A-Z]{2}$/.test(c2) || !times[0] || bits!.tag !== 0x03) return null;
    for (const d of await issuers(c2)) try { const c = new X509Certificate(d); if (algorithmOk(alg!, null, Buffer.from(tbs!.raw), c.publicKey, bits!.body.subarray(1))) return { key: keyId(c), country: c2, issuedAt: time(times[0]), nextAt: times[1] ? time(times[1]) : null, serials: gone ? children(gone).map((x) => serialOf(child(x, 0, 0x02).body.toString('hex'))) : [] }; } catch { /* the next certificate of this country */ }
    return null;
  } catch { return null; }
}
/** The .ml file inside the published zip. */
function unzip(z: Buffer): Buffer {
  let e = z.length - 22; while (e >= 0 && z.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) throw new Error('zip'); let at = z.readUInt32LE(e + 16);
  for (let i = z.readUInt16LE(e + 10); i > 0; i--) {
    if (z.readUInt32LE(at) !== 0x02014b50) throw new Error('zip'); const method = z.readUInt16LE(at + 10), size = z.readUInt32LE(at + 20), n = z.readUInt16LE(at + 28), name = z.subarray(at + 46, at + 46 + n).toString('latin1'), local = z.readUInt32LE(at + 42);
    if (/\.ml$/i.test(name)) { const from = local + 30 + z.readUInt16LE(local + 26) + z.readUInt16LE(local + 28), b = z.subarray(from, from + size); return method === 0 ? b : inflateRawSync(b, { maxOutputLength: 8_000_000 }); }
    at += 46 + n + z.readUInt16LE(at + 30) + z.readUInt16LE(at + 32);
  }
  throw new Error('zip');
}
