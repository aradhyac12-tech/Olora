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
