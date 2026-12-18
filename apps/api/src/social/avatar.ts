// Uploaded profile photos. The browser crops and re-encodes; the server trusts none of that: it accepts only a small baseline or
// progressive JPEG and rebuilds it without EXIF (GPS position), other metadata, comments or trailing bytes.
export const MAX_AVATAR_BYTES = 100 * 1024;
export const MAX_AVATAR_SIDE = 512;
export const AVATAR_PATH = '/v1/avatars/';

const SOF = new Set([0xc0, 0xc1, 0xc2]);
/** Segments a picture needs: frame, Huffman and quantisation tables, restart interval, scan. Everything else is dropped. */
const KEEP = new Set([...SOF, 0xc4, 0xdb, 0xdd, 0xda]);

/** Returns the cleaned JPEG, or null when the input is not an acceptable one. */
export function cleanJpeg(b: Buffer): Buffer | null {
  if (b.length > MAX_AVATAR_BYTES || b.length < 100 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts: Buffer[] = [b.subarray(0, 2)];
  let i = 2, framed = false, scanned = false;
  while (i < b.length) {
    if (b[i] !== 0xff) return null;
    while (b[i + 1] === 0xff) i++; // fill bytes
    const marker = b[i + 1];
    if (marker === undefined) return null;
    if (marker === 0xd9) { // end of image: anything after it is ignored
      if (!framed || !scanned) return null;
      parts.push(Buffer.from([0xff, 0xd9]));
      return Buffer.concat(parts);
    }
    if (i + 4 > b.length) return null;
    const len = b.readUInt16BE(i + 2), end = i + 2 + len;
    if (len < 2 || end > b.length) return null;
    if (SOF.has(marker)) {
      if (framed || len < 8) return null;
      const height = b.readUInt16BE(i + 5), width = b.readUInt16BE(i + 7);
      if (!width || !height || width > MAX_AVATAR_SIDE || height > MAX_AVATAR_SIDE) return null;
      framed = true;
    } else if (marker >= 0xc0 && marker <= 0xcf && !KEEP.has(marker)) return null; // other frame types
    if (KEEP.has(marker)) parts.push(b.subarray(i, end));
    i = end;
    if (marker === 0xda) { // compressed data runs until the next real marker (not a stuffed byte or a restart marker)
      let j = i;
      while (j + 1 < b.length && !(b[j] === 0xff && b[j + 1] !== 0x00 && !(b[j + 1]! >= 0xd0 && b[j + 1]! <= 0xd7))) j++;
      if (j + 1 >= b.length) return null;
      parts.push(b.subarray(i, j));
      i = j; scanned = true;
    }
  }
  return null;
}
