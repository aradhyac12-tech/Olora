// The small part of ASN.1 (DER) that passport chips and certificate lists need. Strict: a length that does not fit ends the reading with an error.
export interface Der { tag: number; /** The whole element. */ raw: Buffer; /** Its content. */ body: Buffer }
export function element(b: Buffer, at = 0): { der: Der; next: number } {
  let i = at; const need = (n: number): void => { if (i + n > b.length) throw new Error('der'); };
  need(2); let tag = b[i++]!; if ((tag & 0x1f) === 0x1f) { let c = 0, x: number; do { need(1); x = b[i++]!; tag = tag * 256 + x; if (++c > 2) throw new Error('der'); } while (x & 0x80); }
  need(1); let len = b[i++]!; if (len === 0x80) throw new Error('der'); // indefinite length is not DER
  if (len > 0x80) { const n = len & 0x7f; if (n > 4) throw new Error('der'); need(n); len = 0; for (let k = 0; k < n; k++) len = len * 256 + b[i++]!; }
  need(len); return { der: { tag, raw: b.subarray(at, i + len), body: b.subarray(i, i + len) }, next: i + len };
}
export function children(d: Der): Der[] { const out: Der[] = []; let i = 0; while (i < d.body.length) { const e = element(d.body, i); out.push(e.der); i = e.next; if (out.length > 200_000) throw new Error('der'); } return out; }
export function child(d: Der | undefined, n: number, tag?: number): Der { if (!d) throw new Error('der'); const c = children(d)[n]; if (!c || (tag !== undefined && c.tag !== tag)) throw new Error('der'); return c; }
export function oid(d: Der): string {
  if (d.tag !== 0x06 || !d.body.length) throw new Error('der'); const out: number[] = []; let v = 0; for (const x of d.body) { v = v * 128 + (x & 0x7f); if (!(x & 0x80)) { out.push(v); v = 0; } }
  const f = out.shift()!; return [f < 40 ? 0 : f < 80 ? 1 : 2, f < 40 ? f : f < 80 ? f - 40 : f - 80, ...out].join('.');
}
/** An octet string, also when it is cut into pieces. */
export const octets = (d: Der): Buffer => { if (d.tag === 0x04) return d.body; if (d.tag === 0x24) return Buffer.concat(children(d).map(octets)); throw new Error('der'); };
