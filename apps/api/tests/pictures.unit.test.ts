// Photographs from a gallery: real files of every kind, opened by the code the picture worker runs. All pictures are made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { pictureKind } from '../src/vision/kind.ts';
import { HEIC_MEMORY, prepare, type Prepared } from '../src/vision/prepare.ts';
import { jpegHeld, jpegSize } from '../src/vision/size.ts';
import { LocalVision } from '../src/vision/client.ts';
import { readZone } from '../src/trust/checks/mrz.ts';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url)), specimen = fx('specimen.jpg');
type Good = Extract<Prepared, { ok: true }>;
const good = async (b: Uint8Array, how = {}): Promise<Good> => { const r = await prepare(b, how); assert.ok(r.ok, JSON.stringify(r)); return r; }, bad = async (b: Uint8Array) => { const r = await prepare(b); assert.ok(!r.ok); return r.problem; };
/** How far apart two pictures are, 0 to 255, after making them equally small. */
const apart = async (a: Buffer, b: Buffer): Promise<number> => { const s = (x: Buffer) => sharp(x).greyscale().resize(64, 44, { fit: 'fill' }).raw().toBuffer(), [p, q] = await Promise.all([s(a), s(b)]); return p.reduce((n, v, i) => n + Math.abs(v - q[i]!), 0) / p.length; };

test('JPEG, PNG, WebP and HEIC become the same plain JPEG, and the kind comes from the bytes', async () => {
  for (const [kind, file] of [['jpeg', specimen], ['png', await sharp(specimen).png().toBuffer()], ['webp', await sharp(specimen).webp({ quality: 85 }).toBuffer()], ['heic', fx('specimen.heic')]] as const) {
    assert.equal(pictureKind(file), kind); const r = await good(file); assert.equal(r.kind, kind); assert.deepEqual([r.from.width, r.from.height, r.width, r.height], [1250, 880, 1250, 880], kind); assert.deepEqual(jpegSize(r.jpeg), { width: 1250, height: 880 }); assert.ok(await apart(r.jpeg, specimen) < 4, `${kind} looks the same`); assert.deepEqual(r.issues, []);
  }
});
test('a wrong, renamed, cut-off, damaged or enormous file is explained and never opened further than needed', async () => {
  assert.equal(await bad(Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(300)])), 'unsupported'); assert.equal(await bad(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"/>'.padEnd(300))), 'unsupported'); assert.equal(await bad(await sharp(specimen).avif({ quality: 40, effort: 0 }).toBuffer()), 'unsupported'); assert.equal(await bad(await sharp(specimen).gif().toBuffer()), 'unsupported');
  assert.equal(await bad(specimen.subarray(0, 60_000)), 'corrupt'); assert.equal(await bad(Buffer.concat([specimen.subarray(0, 4), Buffer.alloc(5000, 7)])), 'corrupt'); assert.equal(await bad(fx('specimen.heic').subarray(0, 9000)), 'corrupt'); assert.equal(await bad(Buffer.concat([fx('specimen.heic').subarray(0, 32), Buffer.alloc(4000, 1)])), 'corrupt');
  const bomb = Buffer.from(await sharp({ create: { width: 500, height: 500, channels: 3, background: '#fff' } }).png().toBuffer()); bomb.writeUInt32BE(30_000, 16); bomb.writeUInt32BE(30_000, 20); const t = Date.now(); assert.ok(['too_large', 'corrupt'].includes(await bad(bomb))); assert.ok(Date.now() - t < 2000);
  const wide = await sharp({ create: { width: 9000, height: 5000, channels: 3, background: '#fff' } }).png().toBuffer(); assert.ok(wide.length < 400_000, 'small file'); assert.equal(await bad(wide), 'too_large'); assert.equal(await bad(await sharp(specimen).resize(500, 352).jpeg().toBuffer()), 'too_small');
});
test('a small file that needs too much memory is refused from its header: progressive JPEG, colours sent one after the other, interlaced 16-bit PNG, HEIC', async () => {
  const flat = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#c8b4a0' }, limitInputPixels: false }), quick = async (b: Buffer): Promise<string> => { const t = Date.now(), r = await bad(b); assert.ok(Date.now() - t < 1500, 'before it is opened'); return r; };
  const plain = await flat(8000, 7900).jpeg({ quality: 40 }).toBuffer(), prog = await flat(8000, 7900).jpeg({ quality: 40, progressive: true }).toBuffer(); assert.ok(prog.length < 1_500_000, 'a small file');
  assert.equal(jpegHeld(plain), 0); assert.ok((await prepare(plain)).ok, 'the same photo, ordinary, is fine'); assert.ok(jpegHeld(prog)! > 180_000_000); assert.equal(await quick(prog), 'too_large');
  const full = await flat(5000, 5000).jpeg({ quality: 40, progressive: true, chromaSubsampling: '4:4:4' }).toBuffer(); assert.ok(jpegHeld(full)! > 149_000_000); assert.equal(await quick(full), 'too_large'); const usual = await sharp(specimen).resize(4000).jpeg({ progressive: true }).toBuffer(); assert.ok(jpegHeld(usual)! > 0 && (await prepare(usual)).ok, 'an ordinary progressive photo is fine');
  const at = plain.indexOf(Buffer.from([0xff, 0xda])), split = Buffer.concat([plain.subarray(0, at), Buffer.from([0xff, 0xda, 0, 8, 1, plain[at + 5]!, plain[at + 6]!, 0, 63, 0]), plain.subarray(at + 14)]); assert.ok(jpegHeld(split)! > 180_000_000, 'one colour in the first scan'); assert.equal(await quick(split), 'too_large');
  // Bytes between two parts of the file are passed over by the decoder, so they must not make the file look ordinary: a stray byte, a stuffed or lone marker, a part with an impossible length.
  for (const [what, extra] of [['stray byte', [0]], ['stuffed marker', [0xff, 0]], ['marker without a length', [0xff, 0xd0]], ['fill bytes', [0xff, 0xff]], ['impossible length', [0xff, 0xfe, 0, 0]]] as Array<[string, number[]]>) for (const [name, f] of [['progressive', prog], ['one colour in the first scan', split]] as Array<[string, Buffer]>) {
    const first = 4 + f.readUInt16BE(4), odd = Buffer.concat([f.subarray(0, first), Buffer.from(extra), f.subarray(first)]); assert.equal((await sharp(odd, { limitInputPixels: false }).metadata()).width, 8000, `${what}: it still opens`); assert.ok(jpegHeld(odd)! > 180_000_000, `${what}, ${name}`); assert.equal(await quick(odd), 'too_large', `${what}, ${name}`);
  }
  const small = await sharp(specimen).jpeg({ progressive: true }).toBuffer(), first = 4 + small.readUInt16BE(4); assert.ok((await prepare(Buffer.concat([small.subarray(0, first), Buffer.from([0]), small.subarray(first)]))).ok, 'an ordinary photo with a stray byte is still fine'); assert.equal(jpegHeld(small.subarray(0, 60)), null, 'cannot tell is not "ordinary"');
  const png = Buffer.from(await flat(700, 700).png({ progressive: true }).toBuffer()), size = (w: number, h: number, depth: number, colour: number) => { const b = Buffer.from(png); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); b[24] = depth; b[25] = colour; b.writeUInt32BE(crc32(b.subarray(12, 29)), 29); return b; }; assert.equal(await quick(size(6000, 6000, 16, 6)), 'too_large'); assert.equal(await quick(size(6000, 6000, 8, 6)), 'too_large'); assert.equal(await quick(size(3000, 3000, 16, 6)), 'corrupt', 'small enough, and then really opened');
  const most = HEIC_MEMORY.most, grow = WebAssembly.Memory.prototype.grow, box = Buffer.alloc(30_000_000), padded = Buffer.concat([fx('specimen.heic'), box]); box.writeUInt32BE(box.length, 0); box.write('free', 4); box.copy(padded, fx('specimen.heic').length); assert.ok((await prepare(padded)).ok, 'an empty part at the end does not matter'); HEIC_MEMORY.most = 20_000_000; try { assert.equal(await bad(padded), 'too_large', 'the library asked for more than it may have'); } finally { HEIC_MEMORY.most = most; } assert.equal(WebAssembly.Memory.prototype.grow, grow); assert.ok((await prepare(fx('specimen.heic'))).ok);
  const lie = Buffer.from(fx('specimen.heic')), i = lie.indexOf('ispe'); lie.writeUInt32BE(420, i + 8); lie.writeUInt32BE(420, i + 12); assert.equal(await bad(lie), 'corrupt', 'the size outside is not the size inside');
});
test('upright, without place, time or program name, and never larger than needed', async () => {
  const side = await sharp(specimen).rotate(270).jpeg({ quality: 92 }).withExif({ IFD0: { Orientation: '6', Software: 'Adobe Photoshop 26' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '42/1 52/1 0/1' } }).toBuffer(), tagged = await sharp(side).metadata(); assert.ok(tagged.exif);
  const file = tagged.orientation === 6 ? side : await sharp(side).withMetadata({ orientation: 6 }).toBuffer(), r = await good(file); assert.deepEqual([r.upright, r.width, r.height], [true, 1250, 880]); assert.ok(await apart(r.jpeg, specimen) < 6); const m = await sharp(r.jpeg).metadata(); assert.equal(m.exif, undefined); assert.ok(!r.jpeg.includes('Photoshop')); assert.equal((await good(side)).program, true); assert.equal((await good(specimen)).program, false);
  const big = await good(await sharp(specimen).resize(5000, 3520).jpeg({ quality: 80 }).toBuffer()); assert.ok(big.smaller && Math.max(big.width, big.height) <= 2000 && big.jpeg.length <= 1_300_000); assert.deepEqual(big.from, { width: 5000, height: 3520 });
});
test('turning and cutting start from the original, so a small document in a large photo keeps its detail', async () => {
  const wide = await sharp({ create: { width: 5000, height: 4000, channels: 3, background: '#777' } }).composite([{ input: await sharp(specimen).resize(1500, 1056).toBuffer(), left: 1000, top: 2000 }]).jpeg({ quality: 92 }).toBuffer(), cut = { x: 0.2, y: 0.5, w: 0.3, h: 0.264 };
  const r = await good(wide, { cut }); assert.ok(r.width > 1100, `${r.width} px, not 600`); assert.ok(await apart(r.jpeg, specimen) < 5); const heic = await good(fx('specimen.heic'), { turns: 1 }); assert.deepEqual([heic.width, heic.height], [880, 1250]);
  const t = await good(wide, { turns: 1, cut: { x: 1 - 0.5 - 0.264, y: 0.2, w: 0.264, h: 0.3 } }); assert.ok(await apart(await sharp(t.jpeg).rotate(270).toBuffer(), specimen) < 6, 'the cut is drawn on the turned picture');
});
test('hints are only hints: blurred, dark, shiny and small photos can still be used', async () => {
  assert.deepEqual((await good(await sharp(specimen).blur(5).jpeg().toBuffer())).issues, ['blurry']); assert.ok((await good(await sharp(specimen).linear(0.2, 0).jpeg().toBuffer())).issues.includes('dark')); assert.ok((await good(await sharp(specimen).linear(2.2, 60).jpeg().toBuffer())).issues.includes('glare')); assert.deepEqual((await good(await sharp(specimen).resize(800).jpeg({ quality: 55 }).toBuffer())).issues, ['small'], 'a phone or a messenger made it smaller');
});
test('through the real worker: a HEIC photo is still readable afterwards, and a damaged one does not stop the next', async () => {
  const V = new LocalVision(), alive = setInterval(() => undefined, 500); try {
    assert.deepEqual(await V.prepare(Buffer.concat([fx('specimen.heic').subarray(0, 32), Buffer.alloc(4000, 1)]), { turns: 0, cut: null }), { ok: false, problem: 'corrupt' }); const [r] = await Promise.all([V.prepare(fx('specimen.heic'), { turns: 0, cut: null }), V.prepare(specimen, { turns: 0, cut: null })]); assert.ok(r.ok);
    const d = await V.document(Buffer.from(r.jpeg), null, fx('face-a.jpg')), z = readZone(d.text, new Date('2026-12-24')); assert.ok(z.ok); assert.equal(z.zone.number, 'AC1234567'); const two = await V.document(fx('specimen-id-front.jpg'), fx('specimen-id-front.jpg'), fx('face-a.jpg')); assert.equal(two.sidesAlike, true); const swapped = await V.document(fx('specimen-id-back.jpg'), fx('specimen-id-front.jpg'), fx('face-a.jpg')); assert.deepEqual([swapped.linesInFront, swapped.sidesAlike, swapped.portrait], [true, false, false]);
  } finally { V.stop(); clearInterval(alive); }
});
