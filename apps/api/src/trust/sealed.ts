// File handling for university evidence. Nothing here executes, renders or OCRs a file: it looks at bytes, never at meaning.
// What it can establish: the file is what it says it is, it is structurally sound, and it carries (or lacks) markers worth a human's attention.
// What it cannot establish: that the institution issued it. That needs a reviewer and an independent check, and is never inferred here.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const MAX_EVIDENCE_BYTES = 6 * 1024 * 1024, MIN_EVIDENCE_BYTES = 100;
export type EvidenceMime = 'application/pdf' | 'image/jpeg' | 'image/png';
export interface FileChecks {
  kind: 'pdf' | 'image'; structurallyValid: boolean;
  // PDF only. All are indicators for the reviewer, not verdicts.
  pdf?: { encrypted: boolean; hasDigitalSignature: boolean; activeContent: boolean; embeddedFiles: boolean; incrementalUpdates: number; producer: string | null; creator: string | null; createdOn: string | null; modifiedOn: string | null; modifiedAfterCreation: boolean };
  indicators: string[];
}
export const sha256Hex = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** What the bytes are, regardless of what the browser or the user claimed. */
export function sniff(b: Uint8Array): EvidenceMime | null {
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return 'application/pdf';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return 'image/png';
  return null;
}
const pdfDate = (s: string | null): string | null => { const m = s?.match(/D:(\d{4})(\d{2})(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };
const field = (text: string, key: string): string | null => { const m = text.match(new RegExp(`/${key}\\s*\\(([^)]{0,120})\\)`)); return m ? m[1]!.replace(/[^\x20-\x7e]/g, '').slice(0, 80) : null; };

/** Structural inspection by byte patterns only. The file is never parsed into objects or rendered. */
export function inspect(b: Uint8Array, mime: EvidenceMime): FileChecks {
  const indicators: string[] = [];
  if (mime !== 'application/pdf') {
    const png = mime === 'image/png' ? b.length > 12 && Buffer.from(b.subarray(b.length - 8)).includes(Buffer.from('IEND')) : b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9;
    if (!png) indicators.push('image_truncated');
    indicators.push('image_cannot_be_verified'); // a photograph or screenshot is never institution-confirmed evidence
    return { kind: 'image', structurallyValid: png, indicators };
  }
  const text = Buffer.from(b).toString('latin1');
  const tail = text.slice(-2048);
  const eof = tail.includes('%%EOF'), hasXref = /\bxref\b|\/Type\s*\/XRef/.test(text), hasRoot = /\/Root\b/.test(text);
  const structurallyValid = eof && hasXref && hasRoot;
  if (!structurallyValid) indicators.push('pdf_corrupted_or_truncated');
  // PDF names may hide letters as #xx escapes ("/J#61vaScript" is "/JavaScript"), so name matching is done on a decoded copy. Streams stay opaque: content inside compressed object streams
  // is not visible to byte patterns (flagged as an indicator for the reviewer; the malware scanner and the human are the controls there). Linear time, bounded memory (the file is capped at 6 MB).
  const names = text.replace(/#([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  const encrypted = /\/Encrypt\b/.test(names), sig = /\/Type\s*\/Sig\b|\/ByteRange\s*\[/.test(names);
  const active = /\/(JavaScript|JS|Launch|OpenAction|AA|RichMedia|XFA|SubmitForm|ImportData|GoToR|GoToE)\b/.test(names), embedded = /\/EmbeddedFile\b/.test(names);
  if (/\/ObjStm\b/.test(names)) indicators.push('pdf_has_object_streams');
  const updates = (text.match(/%%EOF/g) ?? []).length - 1;
  const producer = field(text, 'Producer'), creator = field(text, 'Creator'), created = pdfDate(field(text, 'CreationDate')), modified = pdfDate(field(text, 'ModDate'));
  const modAfter = created !== null && modified !== null && modified > created;
  if (encrypted) indicators.push('pdf_encrypted'); if (active) indicators.push('pdf_active_content'); if (embedded) indicators.push('pdf_embedded_files');
  if (updates > 0) indicators.push('pdf_incrementally_updated'); if (modAfter) indicators.push('pdf_modified_after_creation');
  if (/photoshop|canva|word|pages|libreoffice|writer|paint|gimp|pixelmator/i.test(`${producer ?? ''} ${creator ?? ''}`)) indicators.push('pdf_made_with_general_editor');
  if (!sig) indicators.push('pdf_has_no_digital_signature');
  return { kind: 'pdf', structurallyValid, pdf: { encrypted, hasDigitalSignature: sig, activeContent: active, embeddedFiles: embedded, incrementalUpdates: Math.max(0, updates), producer, creator, createdOn: created, modifiedOn: modified, modifiedAfterCreation: modAfter }, indicators };
}
/** A file that could run something, or that we cannot even read, is refused outright rather than stored. */
export const refusal = (c: FileChecks): string | null => !c.structurallyValid ? 'corrupt' : c.pdf?.activeContent ? 'active_content' : c.pdf?.encrypted ? 'encrypted' : null;

// ---- encryption at rest (application-level, in addition to the database's own). AES-256-GCM, the AAD binds ciphertext to its owner and row.
export interface Sealed { blob: Buffer; iv: Buffer; tag: Buffer }
export function seal(key: Buffer, plain: Uint8Array, aad: string): Sealed {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); c.setAAD(Buffer.from(aad));
  const blob = Buffer.concat([c.update(plain), c.final()]); return { blob, iv, tag: c.getAuthTag() };
}
export function open(key: Buffer, s: Sealed, aad: string): Buffer {
  const d = createDecipheriv('aes-256-gcm', key, s.iv); d.setAAD(Buffer.from(aad)); d.setAuthTag(s.tag); return Buffer.concat([d.update(s.blob), d.final()]);
}
export function parseKey(raw: string | undefined): { key: Buffer | null; problem?: string } {
  const v = (raw ?? '').trim(); if (!v) return { key: null };
  const k = Buffer.from(v, 'base64'); return k.length === 32 ? { key: k } : { key: null, problem: 'EVIDENCE_ENCRYPTION_KEY must be 32 random bytes, base64 encoded' };
}

// ---- short-lived access grants: HMAC over (evidence, actor, expiry) with a key derived from the encryption key. Not a bearer URL: the caller must ALSO hold a session.
const grantKey = (key: Buffer): Buffer => createHmac('sha256', key).update('olora-evidence-grant-v1').digest();
export const GRANT_SECONDS = 120;
export function signGrant(key: Buffer, evidenceId: string, actorId: string, now = Date.now()): { grant: string; expiresAt: string } {
  const exp = Math.floor(now / 1000) + GRANT_SECONDS, mac = createHmac('sha256', grantKey(key)).update(`${evidenceId}.${actorId}.${exp}`).digest('base64url');
  return { grant: `${exp}.${mac}`, expiresAt: new Date(exp * 1000).toISOString() };
}
export function checkGrant(key: Buffer, grant: string, evidenceId: string, actorId: string, now = Date.now()): boolean {
  const m = /^(\d{9,12})\.([A-Za-z0-9_-]{43})$/.exec(grant); if (!m) return false;
  if (Number(m[1]) * 1000 < now) return false;
  const want = createHmac('sha256', grantKey(key)).update(`${evidenceId}.${actorId}.${m[1]}`).digest('base64url');
  return timingSafeEqual(Buffer.from(want), Buffer.from(m[2]!));
}

// ---- versioned keyring. Direct AES-256-GCM with a key identified by a version number stored beside each ciphertext (affiliation_evidence.key_version), so a new key can be added
// and old evidence re-encrypted without losing access. This is NOT envelope encryption through a key-management service: no KMS exists in this deployment (docs/PHASE4_ENCRYPTION_KEY_ROTATION.md).
// Configuration (never in the repository): EVIDENCE_ENCRYPTION_KEYS="2:<base64 32 bytes>,1:<base64 32 bytes>" (the highest version seals new evidence);
// EVIDENCE_ENCRYPTION_KEY alone (the original setting) is version 1.
export interface Keyring { current: number; get(version: number): Buffer | null; versions(): number[] }
export function keyringOf(keys: Map<number, Buffer>): Keyring {
  const cur = Math.max(...keys.keys());
  return { current: cur, get: (v) => keys.get(v) ?? null, versions: () => [...keys.keys()].sort((a, b) => a - b) };
}
export function parseKeyring(single: string | undefined, many: string | undefined): { ring: Keyring | null; problem?: string } {
  const keys = new Map<number, Buffer>();
  const one = parseKey(single); if (one.problem) return { ring: null, problem: one.problem }; if (one.key) keys.set(1, one.key);
  for (const part of (many ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const m = /^(\d{1,4}):([A-Za-z0-9+/]+={0,2})$/.exec(part); if (!m) return { ring: null, problem: 'EVIDENCE_ENCRYPTION_KEYS must look like 2:<base64>,1:<base64>' };
    const v = Number(m[1]), k = parseKey(m[2]); if (v < 1 || v > 32000 || !k.key) return { ring: null, problem: 'EVIDENCE_ENCRYPTION_KEYS: each key must be 32 random bytes, base64 encoded, version 1-32000' };
    if (keys.has(v) && !keys.get(v)!.equals(k.key)) return { ring: null, problem: `EVIDENCE_ENCRYPTION_KEY and EVIDENCE_ENCRYPTION_KEYS disagree about key version ${v}` };
    keys.set(v, k.key);
  }
  return keys.size ? { ring: keyringOf(keys) } : { ring: null };
}
