import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanJpeg, MAX_AVATAR_BYTES } from '../src/social/avatar.ts';
import { jpeg, segment } from './jpegFixture.ts';

test('photo: a plain JPEG is accepted unchanged', () => { assert.deepEqual(cleanJpeg(jpeg()), jpeg()); });
test('photo: EXIF, comments and trailing bytes are removed', () => {
  const dirty = jpeg({ extra: [segment(0xe1, Buffer.from('Exif\0\0GPS-SECRET')), segment(0xfe, Buffer.from('COMMENT-SECRET'))], tail: Buffer.from('<script>TAIL-SECRET</script>') });
  const out = cleanJpeg(dirty)!;
  assert.deepEqual(out, jpeg()); assert.ok(!out.includes('SECRET'));
});
test('photo: other formats, oversize, huge dimensions and broken files are refused', () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(200)]);
  for (const bad of [Buffer.alloc(0), png, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'.padEnd(200)), jpeg({ side: 513 }), jpeg({ side: 0 }),
    jpeg({ scan: MAX_AVATAR_BYTES }), jpeg().subarray(0, jpeg().length - 2), jpeg({ frame: false })]) assert.equal(cleanJpeg(bad), null);
});
