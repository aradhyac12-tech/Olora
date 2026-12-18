// Provider configuration. A method is available only when its provider is fully configured; nothing is ever mocked.
import { createPublicKey } from 'node:crypto';
import type { DiditConfig } from './didit.ts';
export type IdvMethod = 'passport' | 'aadhaar' | 'pan';
export interface IdvProvider { id: string; publicKey: string; startUrl: string }
export interface IdvConfig { fingerprintKey: Buffer | null; providers: Partial<Record<IdvMethod, IdvProvider>>; indiaAssessed: boolean; didit?: DiditConfig }
export const IDV_NONE: IdvConfig = { fingerprintKey: null, providers: {}, indiaAssessed: false };
export function idvConfigFrom(env: Record<string, string | undefined>, problems: string[]): IdvConfig {
  const fk = (env.IDV_FINGERPRINT_KEY ?? '').trim();
  let fingerprintKey: Buffer | null = null;
  if (fk) { if (/^[0-9a-f]{64,}$/i.test(fk)) fingerprintKey = Buffer.from(fk, 'hex'); else problems.push('IDV_FINGERPRINT_KEY must be at least 32 bytes as hex'); }
  const indiaAssessed = (env.IDV_INDIA_DATA_ASSESSMENT_DONE ?? '').trim().toLowerCase() === 'true';
  const providers: IdvConfig['providers'] = {};
  let didit: DiditConfig | undefined;
  if ((env.IDV_PASSPORT_PROVIDER ?? '').trim() === 'didit') { // Didit: authenticated by an API key we hold and a webhook secret; no signing key of ours is involved
    const apiKey = (env.DIDIT_API_KEY ?? '').trim(), workflowId = (env.DIDIT_WORKFLOW_ID ?? '').trim(), webhookSecret = (env.DIDIT_WEBHOOK_SECRET ?? '').trim(), rt = (env.IDV_RETURN_URL ?? '').trim();
    if (!apiKey || !workflowId || !webhookSecret) problems.push('IDV_PASSPORT_PROVIDER=didit needs DIDIT_API_KEY, DIDIT_WORKFLOW_ID and DIDIT_WEBHOOK_SECRET');
    else if (!fingerprintKey) problems.push('IDV_PASSPORT_PROVIDER=didit needs IDV_FINGERPRINT_KEY');
    else if (rt && !/^https:\/\/[^\s]+$/.test(rt)) problems.push('IDV_RETURN_URL must be an https address');
    else { didit = { apiKey, workflowId, webhookSecret, returnUrl: rt || null, baseUrl: 'https://verification.didit.me' }; providers.passport = { id: 'didit', publicKey: '', startUrl: didit.baseUrl }; }
  }
  for (const m of ['passport', 'aadhaar', 'pan'] as const) {
    const P = `IDV_${m.toUpperCase()}_`, id = (env[P + 'PROVIDER'] ?? '').trim(), pem = (env[P + 'PUBLIC_KEY'] ?? '').trim().replace(/\\n/g, '\n'), url = (env[P + 'START_URL'] ?? '').trim();
    if (m === 'passport' && didit) continue;
    if (!id && !pem && !url) continue;
    if (!/^[a-z0-9_-]{1,32}$/.test(id) || !/^https:\/\/[^\s]+$/.test(url)) { problems.push(`${P}PROVIDER (a short name) and an https ${P}START_URL are both needed`); continue; }
    try { if (createPublicKey(pem).asymmetricKeyType !== 'ed25519') throw new Error('type'); } catch { problems.push(`${P}PUBLIC_KEY must be an Ed25519 public key in PEM form`); continue; }
    if (m !== 'passport' && !indiaAssessed) { problems.push(`${P}* is set but IDV_INDIA_DATA_ASSESSMENT_DONE is not true: confirm the legal assessment for Indian identity data first`); continue; }
    if (!fingerprintKey) { problems.push(`${P}* needs IDV_FINGERPRINT_KEY`); continue; }
    providers[m] = { id, publicKey: pem, startUrl: url };
  }
  return { fingerprintKey, providers, indiaAssessed, didit };
}
