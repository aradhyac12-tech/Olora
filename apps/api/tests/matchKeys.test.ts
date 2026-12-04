import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMatchKeys } from '../src/discovery/matchTokens.ts';

const K = (n: number) => Buffer.alloc(n, 7).toString('base64url');

test('match keys: a bare generated secret works as version 1; short or malformed ones are refused', () => {
  const bare = parseMatchKeys('abcdefghijklmnopqrstuvwxyz0123456789+/=ABCD', true);
  assert.equal(bare.keys?.current.version, 1); assert.equal(bare.keys?.current.key.length, 32);
  assert.ok(parseMatchKeys('too-short', true).problem);
  assert.ok(parseMatchKeys(`1:${K(16)}`, true).problem, 'explicit keys must be 32 bytes');
  assert.ok(parseMatchKeys(`1:${K(32)},1:${K(32)}`, true).problem, 'repeated version');
});

test('match keys: rotation form puts the first entry current; none in production means off, none in development uses a dev key', () => {
  const r = parseMatchKeys(`2:${K(32)},1:${K(33)}`, true);
  assert.equal(r.keys?.current.version, 2); assert.deepEqual(r.keys?.all.map((k) => k.version), [2, 1]);
  assert.equal(parseMatchKeys('', true).keys, null); assert.ok(parseMatchKeys(undefined, true).problem);
  assert.ok(parseMatchKeys('', false).keys);
});
