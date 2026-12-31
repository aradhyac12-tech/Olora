// What a file is, from its own bytes. Names and types given by a browser are not looked at. No library is loaded here, so the API can refuse a wrong file at once.
export type PictureKind = 'jpeg' | 'png' | 'webp' | 'heic';
export const MAX_IMPORT_BYTES = 8_000_000;
const HEIC = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);
export function pictureKind(b: Uint8Array): PictureKind | null {
  if (b.length < 16) return null; const v = Buffer.from(b.buffer, b.byteOffset, b.byteLength), t = (a: number, z: number) => v.toString('latin1', a, z);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (t(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (t(0, 4) === 'RIFF' && t(8, 12) === 'WEBP') return 'webp';
  if (t(4, 8) !== 'ftyp') return null;
  const end = Math.min(v.readUInt32BE(0), 256, v.length), brands: string[] = [t(8, 12)]; for (let i = 16; i + 4 <= end; i += 4) brands.push(t(i, i + 4));
  return HEIC.has(brands[0]!) && !brands.includes('avif') ? 'heic' : null;
}
