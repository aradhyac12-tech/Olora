// Didit (didit.me) as the passport identity provider. Based on Didit's published v3 documentation (docs.didit.me): session creation, X-Signature-V2 webhooks and the decision endpoint.
// The webhook only TRIGGERS a check: the result that counts is fetched from Didit with our API key, so a forged or edited webhook body can never verify anyone.
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface DiditConfig { apiKey: string; workflowId: string; webhookSecret: string; returnUrl: string | null; baseUrl: string }
export type Http = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; json(): Promise<unknown> }>;

/** Sorted keys at every level, compact separators, Unicode kept. JavaScript already writes whole-valued numbers without a decimal point. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v as object).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson((v as Record<string, unknown>)[k])).join(',') + '}';
  return JSON.stringify(v) ?? 'null';
}
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
/** X-Signature-V2: HMAC-SHA256 (hex) of the canonical body, keyed with the destination secret; timestamp within 300 s; the -Previous header is honoured for 24 h after a secret rotation. */
export function verifyDiditSignature(body: unknown, h: Record<string, string | string[] | undefined>, secret: string, now: Date): boolean {
  const g = (k: string) => { const v = h[k]; return (Array.isArray(v) ? v[0] : v) ?? ''; };
  const ts = Number(g('x-timestamp')); if (!Number.isFinite(ts) || Math.abs(now.getTime() / 1000 - ts) > 300) return false;
  const want = createHmac('sha256', secret).update(canonicalJson(body)).digest('hex');
  return [g('x-signature-v2'), g('x-signature-v2-previous')].some((s) => s.length === 64 && same(s.toLowerCase(), want));
}
const post = async (http: Http, url: string, key: string, body: unknown) => { const ac = new AbortController(), t = setTimeout(() => ac.abort(), 10_000); try { return await http(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key }, body: JSON.stringify(body), signal: ac.signal }); } finally { clearTimeout(t); } };
export async function createSession(http: Http, c: DiditConfig, vendorData: string): Promise<{ sessionId: string; url: string } | null> {
  try {
    const r = await post(http, `${c.baseUrl}/v3/session/`, c.apiKey, { workflow_id: c.workflowId, vendor_data: vendorData, ...(c.returnUrl ? { callback: c.returnUrl } : {}) });
    const j = (await r.json()) as Record<string, unknown>;
    if (r.status !== 201 && r.status !== 200) return null;
    return typeof j.session_id === 'string' && typeof j.url === 'string' && /^https:\/\//.test(j.url) ? { sessionId: j.session_id, url: j.url } : null;
  } catch { return null; }
}
export async function fetchDecision(http: Http, c: DiditConfig, sessionId: string): Promise<Record<string, unknown> | null> {
  try {
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 10_000);
    try { const r = await http(`${c.baseUrl}/v3/session/${encodeURIComponent(sessionId)}/decision/`, { method: 'GET', headers: { 'x-api-key': c.apiKey }, signal: ac.signal }); if (r.status !== 200) return null; const j = await r.json(); return j && typeof j === 'object' ? j as Record<string, unknown> : null; } finally { clearTimeout(t); }
  } catch { return null; }
}
export interface Mapped { outcome: 'verified' | 'rejected' | 'pending'; credentialValid: boolean | null; given: string; family: string; dob: string; number: string; country: string; reason?: string }
const arr = (v: unknown): Array<Record<string, unknown>> => Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];
// Didit reports ISO alpha-3. Our records and name rules use alpha-2; only countries that change a rule (name order) or that we validate are mapped, others keep the alpha-3 code in the fingerprint only.
const A3: Record<string, string> = { CHN: 'CN', JPN: 'JP', KOR: 'KR', PRK: 'KP', VNM: 'VN', HUN: 'HU', TWN: 'TW', KHM: 'KH', IND: 'IN', KGZ: 'KG', KAZ: 'KZ', RUS: 'RU', UZB: 'UZ', USA: 'US', GBR: 'GB', DEU: 'DE', FRA: 'FR', PAK: 'PK', BGD: 'BD', TUR: 'TR' };
export const alpha2 = (c: string): string => (c.length === 2 ? c : A3[c] ?? '').toUpperCase();
const s = (v: unknown) => typeof v === 'string' ? v : '';
/** "Approved" needs: the session approved, a PASSPORT document approved, and every liveness and face-match step that exists approved. Anything else fails closed. */
export function mapDecision(d: Record<string, unknown>, sessionId: string): Mapped {
  const none: Mapped = { outcome: 'rejected', credentialValid: null, given: '', family: '', dob: '', number: '', country: '' };
  if (s(d.session_id) !== sessionId) return { ...none, reason: 'session_mismatch' };
  const st = s(d.status);
  if (st === 'In Review' || st === 'In Progress' || st === 'Not Started' || st === 'Awaiting User' || st === 'Resubmitted') return { ...none, outcome: 'pending' };
  if (st !== 'Approved') return { ...none, reason: 'provider_rejected' };
  const ids = arr(d.id_verifications), others = [...arr(d.liveness_checks), ...arr(d.face_matches)];
  if (!ids.length || ids.some((x) => s(x.status) !== 'Approved') || others.some((x) => s(x.status) !== 'Approved')) return { ...none, reason: 'provider_rejected' };
  const p = ids[0]!; if (s(p.document_type) !== 'Passport') return { ...none, credentialValid: false, reason: 'not_a_passport' };
  const out: Mapped = { outcome: 'verified', credentialValid: true, given: s(p.first_name), family: s(p.last_name), dob: s(p.date_of_birth), number: s(p.document_number).replace(/[\s-]/g, '').toUpperCase(), country: s(p.issuing_state).toUpperCase().slice(0, 3) };
  return out.given && out.family && out.dob ? out : { ...none, reason: 'provider_incomplete' };
}
