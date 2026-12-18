import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { seal, open, parseKey, parseKeyring, signGrant, checkGrant } from '../src/trust/sealed.ts';

const T = 1_800_000_000_000, K = randomBytes(32), plain = Buffer.from('%PDF-1.4 SECRET-MARKER-12345 student certificate');
test('sealed bytes do not contain the plaintext and open with the right key and context', () => {
  const s = seal(K, plain, 'ev-1'); assert.ok(!s.blob.includes('SECRET-MARKER')); assert.deepEqual(open(K, s, 'ev-1'), plain);
});
test('a wrong key, a wrong record, or a changed byte is refused (never garbage plaintext)', () => {
  const s = seal(K, plain, 'ev-1');
  assert.throws(() => open(randomBytes(32), s, 'ev-1')); assert.throws(() => open(K, s, 'ev-2')); // a sealed file cannot be moved to another record
  const t = { ...s, blob: Buffer.from(s.blob) }; t.blob[0] = t.blob[0]! ^ 1; assert.throws(() => open(K, t, 'ev-1'));
  assert.throws(() => open(K, { ...s, tag: randomBytes(16) }, 'ev-1'));
});
test('every seal uses a fresh nonce', () => { assert.notDeepEqual(seal(K, plain, 'a').iv, seal(K, plain, 'a').iv); });
test('a missing or malformed key configures nothing and never echoes the value', () => {
  assert.equal(parseKey(undefined).key, null); const bad = 'not-a-valid-key-AAAA'; const r = parseKey(bad); assert.equal(r.key, null); assert.ok(!String(r.problem).includes(bad));
  const ring = parseKeyring(undefined, undefined); assert.equal(ring.ring, null);
  const r2 = parseKeyring(undefined, '1:' + bad); assert.equal(r2.ring, null); assert.ok(!String(r2.problem).includes(bad));
});
test('a download grant is bound to the file, the reviewer and the clock, and a wrong key never verifies', () => {
  const g = signGrant(K, 'e', 'r', T);
  assert.equal(checkGrant(K, g.grant, 'e', 'r', T + 500), true); assert.equal(checkGrant(K, g.grant, 'e', 'other', T + 500), false); assert.equal(checkGrant(K, g.grant, 'e2', 'r', T + 500), false);
  assert.equal(checkGrant(K, g.grant, 'e', 'r', T + 10 * 60_000), false, 'expired'); assert.equal(checkGrant(randomBytes(32), g.grant, 'e', 'r', T + 500), false);
});
