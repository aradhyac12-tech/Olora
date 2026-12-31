// Kept apart from faces.ts so that the API can check a picture without loading any model code.
export const MAX_PIXELS = 4_000_000;
/** Width and height from the header, before anything is decompressed. */
export function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 12 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1]!; if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xc2) return { height: (b[i + 5]! << 8) | b[i + 6]!, width: (b[i + 7]! << 8) | b[i + 8]! };
    if (m === 0xda || m === 0xd9) return null;
    const len = (b[i + 2]! << 8) | b[i + 3]!; if (len < 2) return null; i += 2 + len;
  }
  return null;
}
/** Bytes a JPEG decoder has to hold for the WHOLE picture before it can give back the first line. Zero for an ordinary one, which is read in strips; null when the header cannot be followed.
 *  A progressive JPEG, or one that sends its colours one after the other, keeps every coefficient (two bytes each) until the end, however small the result is made. A 2 MB file can ask for 400 MB that way.
 *  It walks the file the way the decoder (libjpeg) does: stray bytes between two parts are passed over, and a part with an impossible length counts as empty. Stricter here would mean "ordinary" for a file that still opens. */
export function jpegHeld(b: Uint8Array): number | null {
  let i = 2, sof = 0, w = 0, h = 0; const parts: Array<[number, number]> = [];
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1]!; if (m === 0xff) { i++; continue; }
    if (m === 0 || m === 1 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // no length follows these
    if (m === 0xda) { // the first scan: does it hold every colour?
      if (!sof) return null; if ((sof === 0xc0 || sof === 0xc1) && b[i + 4]! >= parts.length) return 0;
      const H = Math.max(1, ...parts.map((p) => p[0])), V = Math.max(1, ...parts.map((p) => p[1]));
      return parts.reduce((n, [x, y]) => n + Math.ceil((w * x) / H / 8 + 1) * Math.ceil((h * y) / V / 8 + 1) * 128, 0);
    }
    if (m === 0xd9) return null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { sof = m; h = (b[i + 5]! << 8) | b[i + 6]!; w = (b[i + 7]! << 8) | b[i + 8]!; parts.length = 0; for (let k = 0; k < b[i + 9]! && i + 11 + k * 3 < b.length; k++) parts.push([b[i + 11 + k * 3]! >> 4, b[i + 11 + k * 3]! & 15]); }
    i += 2 + Math.max(2, (b[i + 2]! << 8) | b[i + 3]!);
  }
  return null;
}
