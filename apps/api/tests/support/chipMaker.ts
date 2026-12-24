// Makes artificial passport chips, country certificates and official lists with the OpenSSL program, so that chip.ts is checked against another implementation. No real country, document or person.
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, constants, privateEncrypt, sign, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { checkDigit } from '../../src/trust/idv/passport.ts';

export type Alg = 'rsa' | 'pss' | 'p256' | 'brainpool';
const run = (dir: string, ...a: string[]): void => { execFileSync('openssl', a, { cwd: dir, stdio: 'pipe' }); };
export const der = (tag: number, ...body: Buffer[]): Buffer => { const b = Buffer.concat(body), t = tag > 0xff ? Buffer.from([tag >> 8, tag & 255]) : Buffer.from([tag]), n = b.length; return Buffer.concat([t, n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : n < 65536 ? Buffer.from([0x82, n >> 8, n & 255]) : Buffer.from([0x83, n >> 16, (n >> 8) & 255, n & 255]), b]); };
const SHA256 = Buffer.from('300d06096086480165030402010500', 'hex');
const keyArgs = (a: Alg): string[] => (a === 'rsa' || a === 'pss' ? ['-newkey', 'rsa:2048'] : ['-newkey', 'ec', '-pkeyopt', `ec_paramgen_curve:${a === 'p256' ? 'P-256' : 'brainpoolP256r1'}`]);

export class Country {
  readonly dir = mkdtempSync(join(tmpdir(), 'chip-')); readonly code: string; readonly alg: Alg; private n = 0;
  constructor(code: string, alg: Alg = 'rsa', url = `http://crl.example.test/${code}.crl`) {
    this.code = code; this.alg = alg;
    writeFileSync(join(this.dir, 'c.cnf'), `[req]\ndistinguished_name=d\nprompt=no\n[d]\nC=${code}\nO=Test\nCN=Test CSCA ${code}\n[ca_x]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\ncrlDistributionPoints=URI:${url}\n[ds_x]\nkeyUsage=critical,digitalSignature\n[ca]\ndefault_ca=x\n[x]\ndatabase=index.txt\ncrlnumber=crlnumber\ndefault_md=sha256\ndefault_crl_days=90\n`);
    writeFileSync(join(this.dir, 'index.txt'), ''); writeFileSync(join(this.dir, 'crlnumber'), '01\n');
    run(this.dir, 'req', '-x509', '-nodes', ...keyArgs(alg), '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '3650', '-config', 'c.cnf', '-extensions', 'ca_x', '-sha256');
  }
  get cert(): Buffer { return new X509Certificate(readFileSync(join(this.dir, 'ca.pem'))).raw; }
  /** A document signer. `days` may be negative: already expired. */
  signer(days = 3000): string {
    const s = `ds${++this.n}`; run(this.dir, 'req', '-nodes', ...keyArgs(this.alg), '-keyout', `${s}.key`, '-out', `${s}.csr`, '-config', 'c.cnf', '-subj', `/C=${this.code}/O=Test/CN=Signer ${this.n}`);
    const when = (d: number): string => new Date(Date.now() + d * 86_400_000).toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';
    writeFileSync(join(this.dir, 'ca2.cnf'), `[ca]\ndefault_ca=x\n[x]\ndir=.\nnew_certs_dir=.\ndatabase=index.txt\nserial=serial\ndefault_md=sha256\npolicy=p\nunique_subject=no\n[p]\ncountryName=supplied\norganizationName=optional\ncommonName=supplied\n[ds_x]\nkeyUsage=critical,digitalSignature\n`); if (this.n === 1) writeFileSync(join(this.dir, 'serial'), '0A01\n');
    run(this.dir, 'ca', '-batch', '-config', 'ca2.cnf', '-in', `${s}.csr`, '-out', `${s}.pem`, '-cert', 'ca.pem', '-keyfile', 'ca.key', '-extensions', 'ds_x', '-startdate', when(0), '-enddate', when(days), '-notext'); return s;
  }
  cancel(s: string): void { run(this.dir, 'ca', '-config', 'ca2.cnf', '-revoke', `${s}.pem`, '-cert', 'ca.pem', '-keyfile', 'ca.key'); }
  crl(): Buffer { run(this.dir, 'ca', '-gencrl', '-config', 'c.cnf', '-cert', 'ca.pem', '-keyfile', 'ca.key', '-out', 'l.pem'); run(this.dir, 'crl', '-in', 'l.pem', '-outform', 'DER', '-out', 'l.der'); return readFileSync(join(this.dir, 'l.der')); }
  cms(s: string, type: string, content: Buffer): Buffer {
    writeFileSync(join(this.dir, 'content'), content); run(this.dir, 'cms', '-sign', '-binary', '-nodetach', '-nosmimecap', '-econtent_type', type, '-in', 'content', '-signer', `${s}.pem`, '-inkey', `${s}.key`, '-md', 'sha256', ...(this.alg === 'pss' ? ['-keyopt', 'rsa_padding_mode:pss'] : []), '-outform', 'DER', '-out', 'out.der'); return readFileSync(join(this.dir, 'out.der'));
  }
  done(): void { rmSync(this.dir, { recursive: true, force: true }); }
}
export function lines(country: string, z: { number?: string; dob?: string; exp?: string; name?: string } = {}): string {
  const D = (s: string) => s + checkDigit(s), n = D((z.number ?? 'AC1234567').padEnd(9, '<')), d = D(z.dob ?? '900115'), e = D(z.exp ?? '340101'), x = '<'.repeat(14); return `P<${country.padEnd(3, '<')}${(z.name ?? 'MEMBER<<ANN').padEnd(39, '<')}${n}${country.padEnd(3, '<')}${d}F${e}${x}<${checkDigit(n + d + e + x + '<')}`;
}
export interface Made { sod: Buffer; dg1: Buffer; dg2: Buffer; dg15: Buffer | null; signs(challenge: Buffer): Buffer }
/** One passport. `own`: the chip has its own key, so it can show that it is not a copy. */
export function passport(c: Country, s: string, mrz: string, photo: Buffer, own: 'rsa' | 'ec' | null = null): Made {
  const dg1 = der(0x61, der(0x5f1f, Buffer.from(mrz))), dg2 = der(0x75, der(0x7f61, der(0x02, Buffer.from([1])), der(0x7f60, der(0xa1, der(0x87, Buffer.from([1, 1]))), der(0x5f2e, Buffer.from('FAC\x00010\x00'), Buffer.alloc(38), photo)))); let dg15: Buffer | null = null;
  if (own) { run(c.dir, 'genpkey', '-algorithm', own === 'rsa' ? 'RSA' : 'EC', '-pkeyopt', own === 'rsa' ? 'rsa_keygen_bits:1024' : 'ec_paramgen_curve:P-256', '-out', 'own.key'); run(c.dir, 'pkey', '-in', 'own.key', '-pubout', '-outform', 'DER', '-out', 'own.pub'); dg15 = der(0x6f, readFileSync(join(c.dir, 'own.pub'))); }
  const key = own ? createPrivateKey(readFileSync(join(c.dir, 'own.key'))) : null, h = (n: number, b: Buffer) => der(0x30, der(0x02, Buffer.from([n])), der(0x04, createHash('sha256').update(b).digest()));
  const lds = der(0x30, der(0x02, Buffer.from([0])), SHA256, der(0x30, h(1, dg1), h(2, dg2), ...(dg15 ? [h(15, dg15)] : [])));
  return { dg1, dg2, dg15, sod: der(0x77, c.cms(s, '2.23.136.1.1.1', lds)), signs: (challenge) => {
    if (own === 'ec') return sign('sha256', challenge, { key: key!, dsaEncoding: 'ieee-p1363' });
    const m1 = Buffer.alloc(128 - 20 - 2, 0x5a), hash = createHash('sha1').update(m1).update(challenge).digest(); return privateEncrypt({ key: key!, padding: constants.RSA_NO_PADDING }, Buffer.concat([Buffer.from([0x6a]), m1, hash, Buffer.from([0xbc])]));
  } };
}
export const list = (by: Country, s: string, certs: Buffer[]): Buffer => by.cms(s, '2.23.136.1.1.2', der(0x30, der(0x02, Buffer.from([0])), der(0x31, ...certs)));
export function zipOf(name: string, b: Buffer): Buffer {
  const d = deflateRawSync(b), n = Buffer.from(name), l = Buffer.alloc(30), c = Buffer.alloc(46), e = Buffer.alloc(22); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(b.length, 22); l.writeUInt16LE(n.length, 26);
  c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(b.length, 24); c.writeUInt16LE(n.length, 28); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 8); e.writeUInt16LE(1, 10); e.writeUInt32LE(46 + n.length, 12); e.writeUInt32LE(30 + n.length + d.length, 16); return Buffer.concat([l, n, d, c, n, e]);
}
