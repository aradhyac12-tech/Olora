// Environment -> passkey settings. Passkeys are off until WEBAUTHN_RP_ID is set. Fail fast: a wrong origin would only show up as "passkey failed".
import { readFileSync } from 'node:fs';
import type { PasskeyConfig } from './passkeys.ts';

/** The key that signs the Android app, kept in the repository (it is public) so that it cannot be missing on a server. It counts only for the app's own domain. */
function shipped(rpId: string): string[] {
  const own = JSON.parse(readFileSync(new URL('../../../../android-signing.json', import.meta.url), 'utf8')) as { domain: string; sha256: string[] };
  return own.domain === rpId ? own.sha256 : [];
}

/** The origin Android reports for an app: the SHA-256 of its signing certificate, as keytool prints it (AB:CD:…). */
export function androidOrigin(fingerprint: string): string | null {
  const hex = fingerprint.replace(/[:\s]/g, '');
  return /^[0-9a-fA-F]{64}$/.test(hex) ? `android:apk-key-hash:${Buffer.from(hex, 'hex').toString('base64url')}` : null;
}

export function loadPasskeyConfig(env: Record<string, string | undefined> = process.env): PasskeyConfig | null {
  const rpId = (env.WEBAUTHN_RP_ID ?? '').trim().toLowerCase();
  const prints = (env.ANDROID_CERT_SHA256 ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!rpId) return null;
  const problems: string[] = [];
  if (rpId !== 'localhost' && !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(rpId)) problems.push('WEBAUTHN_RP_ID must be a domain such as heyolora.com, without https://');
  const listed = (env.WEBAUTHN_ORIGINS ?? '').split(',').map((x) => x.trim().replace(/\/$/, '')).filter(Boolean);
  const web = listed.length ? listed : [rpId === 'localhost' ? 'http://localhost' : `https://${rpId}`];
  for (const o of web) {
    let u: URL | null = null; try { u = new URL(o); } catch { /* reported below */ }
    const host = u?.hostname ?? '', secure = u?.protocol === 'https:' || (rpId === 'localhost' && u?.protocol === 'http:');
    if (!u || u.origin !== o || !secure || (host !== rpId && !host.endsWith(`.${rpId}`))) problems.push(`WEBAUTHN_ORIGINS: ${o} is not an https origin of ${rpId}`);
  }
  const android = [...new Set([...shipped(rpId), ...prints].map(androidOrigin))];
  if (android.some((x) => x === null)) problems.push('ANDROID_CERT_SHA256 must be the 64 hex digits of the app signing certificate');
  if (problems.length) throw new Error('Invalid configuration:\n- ' + problems.join('\n- '));
  return { rpId, origins: [...web, ...(android as string[])] };
}
