import assert from 'node:assert/strict';
import { test } from 'node:test';
import { androidOrigin, loadPasskeyConfig } from '../src/auth/config.ts';

const PRINT = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(':');
test('passkeys are off unless a domain is set', () => { assert.equal(loadPasskeyConfig({}), null); assert.equal(loadPasskeyConfig({ ANDROID_CERT_SHA256: PRINT }), null); });
test('the website is the default origin, and the app’s signing certificate adds its own', () => {
  assert.deepEqual(loadPasskeyConfig({ WEBAUTHN_RP_ID: 'heyolora.com' }), { rpId: 'heyolora.com', origins: ['https://heyolora.com'] });
  const c = loadPasskeyConfig({ WEBAUTHN_RP_ID: 'heyolora.com', WEBAUTHN_ORIGINS: 'https://heyolora.com/, https://www.heyolora.com', ANDROID_CERT_SHA256: PRINT })!;
  assert.deepEqual(c.origins, ['https://heyolora.com', 'https://www.heyolora.com', `android:apk-key-hash:${Buffer.from(PRINT.replace(/:/g, ''), 'hex').toString('base64url')}`]);
  assert.equal(androidOrigin('abc'), null);
});
test('mistakes stop the server at start-up', () => {
  for (const env of [{ WEBAUTHN_RP_ID: 'https://heyolora.com' }, { WEBAUTHN_RP_ID: 'heyolora.com', WEBAUTHN_ORIGINS: 'http://heyolora.com' }, { WEBAUTHN_RP_ID: 'heyolora.com', WEBAUTHN_ORIGINS: 'https://evilheyolora.com' },
    { WEBAUTHN_RP_ID: 'heyolora.com', WEBAUTHN_ORIGINS: 'https://heyolora.com/path' }, { WEBAUTHN_RP_ID: 'heyolora.com', ANDROID_CERT_SHA256: '12:34' }]) assert.throws(() => loadPasskeyConfig(env), /Invalid configuration/, JSON.stringify(env));
});
