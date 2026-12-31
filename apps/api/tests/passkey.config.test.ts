import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-expect-error a plain build script without types
import { assetlinks } from '../../../scripts/assetlinks.mjs';
import { androidOrigin, loadPasskeyConfig } from '../src/auth/config.ts';

const PRINT = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(':');
/** What Android reports for the app as APKForge signs it (build log: "V2 Signer: certificate SHA-256 digest"). */
const REAL = 'd31cf2f41d9634ddbef767161bfb4a3c9b7760c15b2383b977a0bc63a72022ba', APP = `android:apk-key-hash:${Buffer.from(REAL, 'hex').toString('base64url')}`;
test('the website names the Android app and its signing key, with nothing set by hand', () => {
  const root = new URL('../../../', import.meta.url).pathname, [link, ...rest] = assetlinks(root, {});
  assert.equal(rest.length, 0); assert.ok(link.relation.includes('delegate_permission/common.get_login_creds'));
  assert.equal(link.target.package_name, 'com.heyolora.app'); assert.deepEqual(link.target.sha256_cert_fingerprints.map((x: string) => x.replace(/:/g, '').toLowerCase()), [REAL]);
  assert.equal(assetlinks(root, { ANDROID_CERT_SHA256: `${PRINT},${REAL}` })[0].target.sha256_cert_fingerprints.length, 2, 'more keys can be added, none twice');
  assert.throws(() => assetlinks(root, { ANDROID_CERT_SHA256: '12:34' }));
});
test('passkeys are off unless a domain is set', () => { assert.equal(loadPasskeyConfig({}), null); assert.equal(loadPasskeyConfig({ ANDROID_CERT_SHA256: PRINT }), null); });
test('the website is the default origin, and the app’s signing certificate adds its own', () => {
  assert.deepEqual(loadPasskeyConfig({ WEBAUTHN_RP_ID: 'heyolora.com' }), { rpId: 'heyolora.com', origins: ['https://heyolora.com', APP] }, 'the app is accepted with nothing set by hand');
  assert.deepEqual(loadPasskeyConfig({ WEBAUTHN_RP_ID: 'staging.example.com' })!.origins, ['https://staging.example.com'], 'the live app is not accepted on another domain');
  const c = loadPasskeyConfig({ WEBAUTHN_RP_ID: 'heyolora.com', WEBAUTHN_ORIGINS: 'https://heyolora.com/, https://www.heyolora.com', ANDROID_CERT_SHA256: PRINT })!;
  assert.deepEqual(c.origins, ['https://heyolora.com', 'https://www.heyolora.com', APP, `android:apk-key-hash:${Buffer.from(PRINT.replace(/:/g, ''), 'hex').toString('base64url')}`]);
  assert.equal(androidOrigin('abc'), null);
});
test('mistakes stop the server at start-up', () => {
  for (const env of [{ WEBAUTHN_RP_ID: 'https://heyolora.com' }, { WEBAUTHN_RP_ID: 'heyolora.com', WEBAUTHN_ORIGINS: 'http://heyolora.com' }, { WEBAUTHN_RP_ID: 'heyolora.com', WEBAUTHN_ORIGINS: 'https://evilheyolora.com' },
    { WEBAUTHN_RP_ID: 'heyolora.com', WEBAUTHN_ORIGINS: 'https://heyolora.com/path' }, { WEBAUTHN_RP_ID: 'heyolora.com', ANDROID_CERT_SHA256: '12:34' }]) assert.throws(() => loadPasskeyConfig(env), /Invalid configuration/, JSON.stringify(env));
});
