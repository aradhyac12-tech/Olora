// Environment -> passkey settings. Passkeys are off until WEBAUTHN_RP_ID is set. Fail fast: a wrong origin would only show up as "passkey failed".
import type { PasskeyConfig } from './passkeys.ts';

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
  const android = prints.map(androidOrigin);
  if (android.some((x) => x === null)) problems.push('ANDROID_CERT_SHA256 must be the 64 hex digits of the app signing certificate');
  if (problems.length) throw new Error('Invalid configuration:\n- ' + problems.join('\n- '));
  return { rpId, origins: [...web, ...(android as string[])] };
}
