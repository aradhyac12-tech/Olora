// Where a document picture came from. The server writes a sealed note when it sees a picture and opens it when that picture is sent, so nothing an app claims about it is believed.
// Two ways exist: a file that went through the gallery import, and a picture that Olora's own camera screen announced before it was taken and named by its SHA-256 at once.
// Honest limit: a changed app could push a file through the camera way. The note is a reason to trust the order of events, never proof that a document was in front of a camera.
import { createHmac, randomBytes } from 'node:crypto';
import { open, seal, type Keyring } from '../sealed.ts';

export type Side = 'front' | 'back';
export type Source = 'camera_capture' | 'gallery_import';
export interface PictureNote { source: Source; sha256: string; facts: Record<string, unknown> }
export const TICKET_MS = 10 * 60_000, NOTE_MS = 2 * 3_600_000;

export class PictureProofs {
  private readonly ring: Keyring; private readonly clock: () => Date;
  constructor(ring: Keyring, clock: () => Date) { this.ring = ring; this.clock = clock; }
  /** Its own key, made from the evidence key that already exists. */
  private key(version: number): Buffer | null { const k = this.ring.get(version); return k ? createHmac('sha256', k).update('olora-picture-note-v1').digest() : null; }
  private pack(o: object, about: string): string { const v = this.ring.current, s = seal(this.key(v)!, Buffer.from(JSON.stringify({ ...o, at: this.clock().getTime() })), about), n = Buffer.alloc(2); n.writeUInt16BE(v); return Buffer.concat([n, s.iv, s.tag, s.blob]).toString('base64url'); }
  private unpack(text: string, about: string, ms: number): Record<string, unknown> | null {
    try {
      const b = Buffer.from(text, 'base64url'), k = b.length > 40 ? this.key(b.readUInt16BE(0)) : null; if (!k) return null;
      const o = JSON.parse(open(k, { iv: b.subarray(2, 14), tag: b.subarray(14, 30), blob: b.subarray(30) }, about).toString('utf8')) as Record<string, unknown>, age = this.clock().getTime() - Number(o.at); return age >= -60_000 && age <= ms ? o : null;
    } catch { return null; } // changed, for someone else, or for the other side
  }
  ticket(userId: string, side: Side): string { return this.pack({ n: randomBytes(12).toString('hex') }, `ticket:${userId}:${side}`); }
  /** The one-time number inside a ticket, or null when it is not a valid one for this member and side. Whether it was used before is asked of the database (service.ts): this process may have restarted, or may not be the only one. */
  ticketNumber(userId: string, side: Side, ticket: string): string | null { const t = this.unpack(ticket, `ticket:${userId}:${side}`, TICKET_MS); return t ? String(t.n) : null; }
  /** Only after the ticket was claimed. */
  taken(userId: string, side: Side, sha256: string): string { return this.write(userId, side, { source: 'camera_capture', sha256, facts: { format: 'jpeg' } }); }
  write(userId: string, side: Side, n: PictureNote): string { return this.pack(n, `note:${userId}:${side}`); }
  /** Null when the note is missing, old, changed, about another picture, side or member. */
  read(userId: string, side: Side, text: string, sha256: string): PictureNote | null { const o = this.unpack(text, `note:${userId}:${side}`, NOTE_MS); return o && o.sha256 === sha256 ? { source: o.source as Source, sha256, facts: o.facts as Record<string, unknown> } : null; }
}
