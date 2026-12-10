// The Android app only hears a sign-in return if the APK registers the same link scheme the web code sends.
// The APK builder ignores android-expected-schemes.txt (it overwrites it) and learns extra schemes from a "urlScheme" key in the Capacitor config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string): string => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');

test('the Capacitor config tells the APK builder to register the scheme the app sends', () => {
  const wanted = /APP_SCHEME \?\? '([a-z]+)'/.exec(read('scripts/build-web.mjs'))?.[1];
  assert.equal(wanted, 'olora');
  // The same expression the builder uses on the raw config text.
  const found = [...read('capacitor.config.json').matchAll(/urlScheme["']?\s*[:=]\s*["']([^"']+)["']/g)].map((m) => m[1]);
  assert.deepEqual(found, [wanted]);
  assert.equal(read('android-expected-schemes.txt').trim(), wanted);
});
