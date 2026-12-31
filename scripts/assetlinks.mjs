// Android allows a passkey in the app only if https://<domain>/.well-known/assetlinks.json names the app and the key it is signed with.
// The key comes from android-signing.json, so it can never be forgotten in a hosting setting; ANDROID_CERT_SHA256 may add more (comma-separated).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function assetlinks(root, env = process.env) {
  const own = JSON.parse(readFileSync(resolve(root, 'android-signing.json'), 'utf8')).sha256;
  const prints = [...new Set([...own, ...(env.ANDROID_CERT_SHA256 ?? '').split(',')].map((x) => x.replace(/[:\s]/g, '').toUpperCase()).filter(Boolean))];
  if (!prints.length || prints.some((x) => !/^[0-9A-F]{64}$/.test(x))) throw new Error('android-signing.json and ANDROID_CERT_SHA256 must hold the 64 hex digits of the app signing certificate');
  const { appId } = JSON.parse(readFileSync(resolve(root, 'capacitor.config.json'), 'utf8'));
  // Both relations, as in Google's Credential Manager setup guide.
  return [{ relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'], target: { namespace: 'android_app', package_name: appId, sha256_cert_fingerprints: prints.map((x) => x.match(/../g).join(':')) } }];
}
