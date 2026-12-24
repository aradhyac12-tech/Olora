// Where the official lists come from. Everything fetched here is only believed after its signature was checked (chip.ts).
// - Country certificates: the master list of the German Federal Office for Information Security (BSI). Its terms allow commercial use, but not advertising with it or suggesting a cooperation.
// - Cancelled certificates: each country's own address, printed inside its certificate. Addresses at ICAO are left out: its terms allow non-commercial use only and ask a person to agree.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

import { children, element, oid, octets, type Der } from './der.ts';

export const LIST_URL = 'https://www.bsi.bund.de/SharedDocs/Downloads/DE/BSI/ElekAusweise/CSCA/GermanMasterList.zip?__blob=publicationFile';
export interface Sources { list(): Promise<Buffer>; cancelled(url: string): Promise<Buffer> }

/** The addresses for cancelled certificates inside one certificate. */
export function cancelledUrls(cert: Buffer): string[] {
  try {
    const tbs = children(element(cert).der)[0]!, ext = children(tbs).find((x) => x.tag === 0xa3); if (!ext) return []; const out: string[] = [];
    for (const e of children(children(ext)[0]!)) { const p = children(e); if (oid(p[0]!) !== '2.5.29.31') continue; const walk = (d: Der): void => { if (d.tag === 0x86) out.push(d.body.toString('latin1')); else if ((d.tag & 0x20) !== 0) children(d).forEach(walk); }; walk(element(octets(p[p.length - 1]!)).der); }
    return out.filter((u) => { try { const x = new URL(u); return (x.protocol === 'http:' || x.protocol === 'https:') && !x.port && !x.username && !/(^|\.)icao\.int$/i.test(x.hostname); } catch { return false; } });
  } catch { return []; }
}
const INSIDE = new BlockList(); for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) INSIDE.addSubnet(a, n, 'ipv4'); for (const [a, n] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96]] as const) INSIDE.addSubnet(a, n, 'ipv6');
/** An address in a certificate must lead to the public internet, never into the server's own network. */
export async function outside(host: string, find: (h: string) => Promise<string[]> = async (h) => (await lookup(h, { all: true })).map((x) => x.address)): Promise<boolean> {
  const bare = host.replace(/^\[|\]$/g, ''), all = isIP(bare) ? [bare] : await find(bare); return all.length > 0 && all.every((a) => { const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a), v = m ? m[1]! : a; return !INSIDE.check(v, isIP(v) === 6 ? 'ipv6' : 'ipv4') && !/^::ffff:/i.test(v); });
}
async function download(url: string, max: number, ms: number, allowed: (u: URL) => boolean): Promise<Buffer> {
  let at = new URL(url); const stop = AbortSignal.timeout(ms);
  for (let hop = 0; hop < 4; hop++) {
    if (!allowed(at) || !(await outside(at.hostname))) throw new Error('address'); const r = await fetch(at, { redirect: 'manual', signal: stop, headers: { 'user-agent': 'Olora certificate update' } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { at = new URL(r.headers.get('location')!, at); await r.body?.cancel(); continue; }
    if (!r.ok || !r.body) throw new Error(`status ${r.status}`); const parts: Uint8Array[] = []; let size = 0; for await (const p of r.body) { size += p.length; if (size > max) throw new Error('too large'); parts.push(p); } return Buffer.concat(parts);
  }
  throw new Error('redirects');
}
export const officialSources: Sources = {
  list: () => download(LIST_URL, 8_000_000, 90_000, (u) => u.protocol === 'https:' && /(^|\.)bsi\.(bund\.)?de$/i.test(u.hostname)),
  cancelled: (url) => download(url, 4_000_000, 20_000, (u) => (u.protocol === 'http:' || u.protocol === 'https:') && !/(^|\.)icao\.int$/i.test(u.hostname)),
};


