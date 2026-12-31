// Document-free identity verification: legal name, date of birth and 18+. OLOra stores no credential number and no document.
// A result is "verified" only when a configured provider's SIGNED response is validated and agrees with what the person entered.
import { createHmac } from 'node:crypto';
import type { PgQueryable } from '../../graph/pgStore.ts';
import type { Logger } from '../../introductions/logger.ts';
import { asStr, fail, ok, type Out, type SocialPool } from '../../social/db.ts';
import { open as unseal, seal, type Keyring } from '../sealed.ts';
import { BaseService, iso, trustAudit, verificationEvent } from '../common.ts';
import { checkDob, cmp, fmt, parseYmd, utcToday } from './age.ts';
import type { IdvConfig, IdvMethod } from './config.ts';
import { matchLegalName, type NameMatch } from './names.ts';
import { checkPassport, maskCredential, parseMrzTd3 } from './passport.ts';
import { newState, sameHash, sha, verifyResult } from './signed.ts';
import { alpha2, createSession, fetchDecision, mapDecision, verifyDiditSignature, type Http, type Mapped } from './didit.ts';

export const CONSENT_VERSION = 'v1';
export const ATTEMPT_MINUTES = 60;
export const VERIFIED_YEARS = 2;
export type IdvStatus = 'details_submitted' | 'provider_pending' | 'provider_unavailable' | 'format_validated_identity_unverified' | 'identity_verified' | 'identity_mismatch' | 'age_ineligible'
  | 'needs_review' | 'verification_failed' | 're_verification_required' | 'revoked' | 'cancelled';
const OPEN: IdvStatus[] = ['details_submitted', 'provider_pending'];
export interface IdvInput { method: IdvMethod; given: string; middle?: string | null; family: string; dob: string; consent: boolean; issuingCountry?: string; credentialNumber?: string; expiry?: string; mrz?: [string, string] }
export interface IdvView {
  attemptId: string | null; status: IdvStatus | 'not_started'; method: IdvMethod | null; issuingCountry: string | null; credentialMask: string | null; reason: string | null;
  /** The three results are separate on purpose. */
  outcomes: { inputValidated: boolean; identityVerified: boolean; ageConfirmed: boolean }; verifiedAt: string | null; expiresAt: string | null; redirectUrl?: string;
}
export type Submit = { accepted: true; view: IdvView } | { accepted: false; reason: string };
export interface MethodInfo { id: IdvMethod; available: boolean; recommended: boolean; mode: 'provider' | 'format_only' | 'unavailable'; indiaOnly: boolean; hosted?: boolean }
type Row = Record<string, unknown>;
const EMPTY: IdvView = { attemptId: null, status: 'not_started', method: null, issuingCountry: null, credentialMask: null, reason: null, outcomes: { inputValidated: false, identityVerified: false, ageConfirmed: false }, verifiedAt: null, expiresAt: null };
const clean = (s: unknown, max = 80): string => (typeof s === 'string' ? s.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const NAME_OK = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]{0,78}$/u;

export class IdentityVerificationService extends BaseService {
  private readonly cfg: IdvConfig; private readonly ring: Keyring | null; private readonly clock: () => Date;
  private readonly http: Http;
  constructor(pool: SocialPool, o: { cfg: IdvConfig; keyring: Keyring | null; logger?: Logger; clock?: () => Date; http?: Http }) { super(pool, o.logger); this.cfg = o.cfg; this.http = o.http ?? ((url, init) => fetch(url, init)); this.ring = o.keyring; this.clock = o.clock ?? (() => new Date()); }

  /** What can be offered. A provider-backed method needs a provider AND the key that seals details while an attempt is open. */
  methods(): MethodInfo[] {
    const sealed = !!this.ring;
    return (['passport', 'aadhaar', 'pan'] as const).map((id) => {
      const provider = !!this.cfg.providers[id] && sealed;
      return { id, available: id === 'passport' ? true : provider, recommended: id === 'passport', mode: provider ? 'provider' as const : id === 'passport' ? 'format_only' as const : 'unavailable' as const, indiaOnly: id !== 'passport', hosted: provider && this.cfg.providers[id]?.id === 'didit' };
    });
  }
  private fp(method: string, country: string, number: string): string | null {
    return this.cfg.fingerprintKey ? createHmac('sha256', this.cfg.fingerprintKey).update(`${method}\0${country}\0${number}`).digest('hex') : null;
  }
  private view(r: Row | undefined): IdvView {
    if (!r) return EMPTY;
    const st = asStr(r.status) as IdvStatus;
    return { attemptId: asStr(r.id), status: st, method: asStr(r.method) as IdvMethod, issuingCountry: r.issuing_country ? asStr(r.issuing_country) : null, credentialMask: r.credential_mask ? asStr(r.credential_mask) : null,
      reason: r.reason_code ? asStr(r.reason_code) : null, outcomes: { inputValidated: r.input_validated === true, identityVerified: st === 'identity_verified', ageConfirmed: r.age_confirmed === true && st === 'identity_verified' },
      verifiedAt: r.verified_at ? iso(r.verified_at) : null, expiresAt: r.expires_at ? iso(r.expires_at) : null };
  }

  async get(userId: string): Promise<Out<{ status: IdvView; methods: MethodInfo[] }>> {
    return this.guard('idv.get', async () => {
      await this.pool.query(`UPDATE idv_attempts SET status = 'verification_failed', reason_code = 'attempt_expired', sealed_details = NULL, sealed_iv = NULL, sealed_tag = NULL, updated_at = now()
                              WHERE user_id = $1 AND status IN ('details_submitted','provider_pending') AND expires_at <= now()`, [userId]);
      await this.sync(userId);
      const r = await this.pool.query(`SELECT a.*, ic.expires_at AS evidence_expires_at FROM idv_attempts a LEFT JOIN identity_checks ic ON ic.user_id = a.user_id AND ic.method = 'external_provider' AND ic.status = 'verified' AND a.status = 'identity_verified'
                                        WHERE a.user_id = $1 ORDER BY (a.status = 'identity_verified') DESC, a.created_at DESC LIMIT 1`, [userId]);
      const row = r.rows[0] as Row | undefined; if (row && row.status === 'identity_verified') row.expires_at = row.evidence_expires_at; // the evidence expiry, not the attempt's
      return ok({ status: this.view(row), methods: this.methods() });
    });
  }

  /** The attempt says "verified" only while identity_checks still agrees and has not expired. Expiry, a moderator revoke or a withdrawal all end it here, so no read path can show a stale signal. */
  private async sync(userId: string): Promise<void> {
    await this.tx('idv.sync', async (c) => {
      const a = await c.query(`SELECT id FROM idv_attempts WHERE user_id = $1 AND status = 'identity_verified' FOR UPDATE`, [userId]); if (!a.rows[0]) return ok(null);
      const ic = await c.query(`SELECT status, expires_at FROM identity_checks WHERE user_id = $1 AND method = 'external_provider'`, [userId]);
      const row = ic.rows[0] as { status: string; expires_at: Date | null } | undefined;
      if (row && row.status === 'verified' && row.expires_at && row.expires_at.getTime() > this.clock().getTime()) return ok(null);
      const to: IdvStatus = row && (row.status === 'revoked' || row.status === 'withdrawn') ? 'revoked' : 're_verification_required';
      await c.query(`UPDATE idv_attempts SET status = $2, updated_at = now() WHERE id = $1`, [asStr(a.rows[0].id), to]);
      if (row && (row.status === 'verified' || row.status === 'expired')) await c.query(`UPDATE identity_checks SET status = 'expired', verified_name = NULL, updated_at = now() WHERE user_id = $1 AND method = 'external_provider'`, [userId]); // the legal name goes with the evidence
      await c.query(`UPDATE identity_checks SET verified_name = NULL WHERE user_id = $1 AND method = 'external_provider' AND status <> 'verified' AND verified_name IS NOT NULL`, [userId]);
      await verificationEvent(c, { userId, dimension: 'identity', subjectId: asStr(a.rows[0].id), event: to === 'revoked' ? 'idv_evidence_revoked' : 'idv_evidence_expired', from: 'identity_verified', to, actorId: null });
      return ok(null);
    });
  }

  /** Three separate signals for the owner's Trust overview. All true only while the provider-backed evidence is current; never the name, birth date or number. */
  async signals(userId: string): Promise<Out<{ nameMatched: boolean; dobMatched: boolean; ageConfirmed: boolean; provider: string | null; verifiedAt: string | null; expiresAt: string | null } | null>> {
    return this.guard('idv.signals', async () => {
      await this.sync(userId);
      const r = await this.pool.query(`SELECT a.name_result, a.dob_matched, a.age_confirmed, a.provider_id, a.verified_at, ic.expires_at FROM idv_attempts a JOIN identity_checks ic ON ic.user_id = a.user_id AND ic.method = 'external_provider' AND ic.status = 'verified' AND ic.expires_at > now()
                                       WHERE a.user_id = $1 AND a.status = 'identity_verified'`, [userId]);
      const x = r.rows[0] as Row | undefined; if (!x) return ok(null);
      return ok({ nameMatched: x.name_result === 'exact', dobMatched: x.dob_matched === true, ageConfirmed: x.age_confirmed === true, provider: x.provider_id ? asStr(x.provider_id) : null, verifiedAt: x.verified_at ? iso(x.verified_at) : null, expiresAt: iso(x.expires_at) });
    });
  }

  /** One call carries what the three screens collected. Nothing here ever returns "verified": only a provider callback can. */
  async submit(userId: string, i: IdvInput): Promise<Out<Submit>> {
    const out = await this.submitInner(userId, i);
    const d = this.cfg.didit; if (!d || !out.ok || !out.value.accepted || out.value.view.status !== 'provider_pending' || this.cfg.providers[i.method]?.id !== 'didit') return out;
    const id = out.value.view.attemptId as string, ses = await createSession(this.http, d, id); // the network call happens after the database transaction has closed
    if (!ses) { await this.pool.query(`UPDATE idv_attempts SET status = 'provider_unavailable', reason_code = 'session_failed', sealed_details = NULL, sealed_iv = NULL, sealed_tag = NULL, updated_at = now() WHERE id = $1 AND status = 'provider_pending'`, [id]);
      return ok<Submit>({ accepted: true, view: { ...out.value.view, status: 'provider_unavailable', reason: 'session_failed', redirectUrl: undefined } }); }
    await this.pool.query(`UPDATE idv_attempts SET provider_session_id = $2, updated_at = now() WHERE id = $1`, [id, ses.sessionId]);
    return ok<Submit>({ accepted: true, view: { ...out.value.view, redirectUrl: ses.url } });
  }
  private async submitInner(userId: string, i: IdvInput): Promise<Out<Submit>> {
    return this.tx('idv.submit', async (c) => {
      if (i.consent !== true) return fail('INVALID_INPUT');
      const info = this.methods().find((m) => m.id === i.method); if (!info || !info.available) return ok<Submit>({ accepted: true, view: await this.record(c, userId, i, 'provider_unavailable', { reason: 'provider_unavailable' }) });
      const given = clean(i.given), family = clean(i.family), middle = clean(i.middle ?? '');
      if (!NAME_OK.test(given) || !NAME_OK.test(family) || (middle && !NAME_OK.test(middle))) return ok<Submit>({ accepted: false, reason: 'invalid_name' });
      const dob = checkDob(i.dob, this.clock());
      if (!dob.ok) return dob.reason === 'under_18' ? ok<Submit>({ accepted: true, view: await this.record(c, userId, i, 'age_ineligible', { reason: 'under_18' }) }) : ok<Submit>({ accepted: false, reason: dob.reason });
      const open = await c.query(`SELECT id FROM idv_attempts WHERE user_id = $1 AND status IN ('details_submitted','provider_pending') AND expires_at > now() FOR UPDATE`, [userId]);
      if (open.rows[0]) return ok<Submit>({ accepted: false, reason: 'attempt_in_progress' });
      const v = await c.query(`SELECT 1 FROM idv_attempts WHERE user_id = $1 AND status = 'identity_verified' AND method = $2`, [userId, i.method]);
      if (v.rows[0]) return ok<Submit>({ accepted: false, reason: 'already_verified' });
      let country: string | null = null, number = '', expiry: string | null = null;
      if (i.method === 'passport' && this.cfg.providers.passport?.id !== 'didit') { // with Didit the passport is read from the document itself, so OLOra never collects the number
        const p = checkPassport(i.issuingCountry, i.credentialNumber, i.expiry, this.clock()); if (!p.ok) return ok<Submit>({ accepted: false, reason: p.reason });
        country = i.issuingCountry as string; number = p.number; expiry = fmt(p.expiry);
        if (i.mrz) { // optional: when the zone is supplied it must agree with what was typed
          const m = parseMrzTd3(i.mrz[0], i.mrz[1], this.clock()); if (!m.ok) return ok<Submit>({ accepted: false, reason: m.reason });
          if (m.mrz.number !== number || fmt(m.mrz.dob) !== fmt(dob.dob) || fmt(m.mrz.expiry) !== expiry) return ok<Submit>({ accepted: false, reason: 'mrz_mismatch' });
        }
      }
      const fp = number ? this.fp(i.method, country ?? 'IN', number) : null;
      if (fp) { // one active verified identity per credential, across people
        const dup = await c.query(`SELECT 1 FROM idv_attempts WHERE method = $1 AND credential_fp = $2 AND status = 'identity_verified' AND user_id <> $3`, [i.method, fp, userId]);
        if (dup.rows[0]) return fail('IDENTITY_TAKEN');
      }
      const mask = number ? maskCredential(number) : null, provider = this.cfg.providers[i.method];
      if (!provider || !this.ring) return ok<Submit>({ accepted: true, view: await this.record(c, userId, i, 'format_validated_identity_unverified', { country, mask, fp, expiry, inputValidated: true, reason: 'no_provider' }) });
      const st = newState(), id = (await c.query(`SELECT gen_random_uuid() AS id`)).rows[0]!.id as string, key = this.ring.get(this.ring.current)!;
      const sealed = seal(key, Buffer.from(JSON.stringify({ given, middle, family, dob: fmt(dob.dob) })), `${userId}:${id}`);
      await c.query(`INSERT INTO idv_attempts (id, user_id, method, status, issuing_country, credential_mask, credential_fp, credential_expiry, provider_id, state_hash, sealed_details, sealed_iv, sealed_tag, key_version, input_validated,
                       consent_at, consent_version, consent_provider, expires_at) VALUES ($1,$2,$3,'provider_pending',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true, now(), $14, $15, now() + make_interval(mins => $16::int))`,
        [id, userId, i.method, country, mask, fp, expiry, provider.id, st.hash, sealed.blob, sealed.iv, sealed.tag, this.ring.current, CONSENT_VERSION, provider.id, ATTEMPT_MINUTES]);
      await verificationEvent(c, { userId, dimension: 'identity', subjectId: id, event: 'idv_submitted', from: null, to: 'provider_pending', actorId: userId });
      const r = await c.query(`SELECT * FROM idv_attempts WHERE id = $1`, [id]);
      const view = this.view(r.rows[0] as Row); view.redirectUrl = provider.startUrl + (provider.startUrl.includes('?') ? '&' : '?') + `attempt=${id}&state=${st.state}`;
      return ok<Submit>({ accepted: true, view });
    });
  }

  /** A terminal record with no sealed details. */
  private async record(c: PgQueryable, userId: string, i: IdvInput, status: IdvStatus, x: { reason?: string; country?: string | null; mask?: string | null; fp?: string | null; expiry?: string | null; inputValidated?: boolean }): Promise<IdvView> {
    const r = await c.query(`INSERT INTO idv_attempts (user_id, method, status, reason_code, issuing_country, credential_mask, credential_fp, credential_expiry, input_validated, consent_at, consent_version, consent_provider, expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now(), $10, $11, now() + interval '1 day') RETURNING *`,
      [userId, i.method, status, x.reason ?? null, x.country ?? null, x.mask ?? null, x.fp ?? null, x.expiry ?? null, x.inputValidated === true, CONSENT_VERSION, this.cfg.providers[i.method]?.id ?? 'none']);
    await verificationEvent(c, { userId, dimension: 'identity', subjectId: asStr(r.rows[0]!.id), event: 'idv_' + status, from: null, to: status, actorId: userId, reason: x.reason ?? null });
    return this.view(r.rows[0] as Row);
  }

  /** The provider's signed result. Unauthenticated by session, authenticated by signature. Idempotent on replay of the same result. */
  async callback(body: unknown): Promise<Out<{ status: IdvStatus }>> {
    const peek = (body && typeof body === 'object' ? (body as Record<string, unknown>).attempt : null);
    if (typeof peek !== 'string' || !/^[0-9a-f-]{36}$/.test(peek)) return fail('INVALID_INPUT');
    return this.tx('idv.callback', async (c) => {
      const r = await c.query(`SELECT * FROM idv_attempts WHERE id = $1 FOR UPDATE`, [peek]);
      const a = r.rows[0] as Row | undefined; if (!a) return fail('NOT_FOUND');
      const provider = this.cfg.providers[asStr(a.method) as IdvMethod]; if (!provider || provider.id !== asStr(a.provider_id)) return fail('NOT_FOUND');
      const v = verifyResult(body, provider.publicKey, this.clock()); if (!v.ok) { await trustAudit(c, 'idv_callback_refused', null, 'idv_attempt', peek, { reason: v.reason }); return fail('INVALID_INPUT'); }
      const res = v.result;
      if (res.provider !== provider.id || res.credentialType !== asStr(a.method)) return fail('INVALID_INPUT');
      const seen = await c.query(`INSERT INTO idv_result_nonces (provider, nonce, attempt_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1`, [provider.id, res.nonce, peek]);
      if (!seen.rows[0]) { const prior = await c.query(`SELECT attempt_id FROM idv_result_nonces WHERE provider = $1 AND nonce = $2`, [provider.id, res.nonce]); return asStr(prior.rows[0]?.attempt_id) === peek ? ok({ status: asStr(a.status) as IdvStatus }) : fail('INVALID_INPUT'); }
      if (asStr(a.status) !== 'provider_pending') return ok({ status: asStr(a.status) as IdvStatus });
      if (!sameHash(sha(res.state), asStr(a.state_hash))) return fail('NOT_FOUND');
      const userId = asStr(a.user_id);
      if ((a.expires_at as Date).getTime() <= this.clock().getTime()) return this.finish(c, a, 'verification_failed', { reason: 'attempt_expired' });
      return this.settle(c, a, { ...res, given: res.given ?? '', family: res.family ?? '', dob: res.dob ?? '' });
    });
  }


  /** The one place a provider answer becomes a status, whatever the provider: compares with the sealed details the person entered. */
  private async settle(c: PgQueryable, a: Row, res: { outcome: string; credentialValid?: boolean | null; given: string; family: string; dob: string; number?: string; country?: string; reason?: string }): Promise<Out<{ status: IdvStatus }>> {
    const userId = asStr(a.user_id), peek = asStr(a.id);
    if ((a.expires_at as Date).getTime() <= this.clock().getTime()) return this.finish(c, a, 'verification_failed', { reason: 'attempt_expired' });
      const k = this.ring?.get(Number(a.key_version)); if (!k) return fail('INTERNAL');
      const d = JSON.parse(unseal(k, { blob: a.sealed_details as Buffer, iv: a.sealed_iv as Buffer, tag: a.sealed_tag as Buffer }, `${userId}:${peek}`).toString('utf8')) as { given: string; middle: string; family: string; dob: string };
      if (res.outcome !== 'verified' || res.credentialValid === false) return this.finish(c, a, 'verification_failed', { reason: res.reason ?? (res.credentialValid === false ? 'credential_invalid' : 'provider_rejected') });
      const pd = parseYmd(res.dob); if (!pd || typeof res.given !== 'string' || typeof res.family !== 'string' || !res.given.trim() || !res.family.trim()) return this.finish(c, a, 'verification_failed', { reason: 'provider_incomplete' });
      if (cmp(pd, parseYmd(d.dob)!) !== 0) return this.finish(c, a, 'identity_mismatch', { reason: 'dob_mismatch', dobMatched: false });
      const age = checkDob(res.dob, this.clock());
      if (!age.ok) return this.finish(c, a, 'age_ineligible', { reason: 'under_18', dobMatched: true });
      const nm: NameMatch = matchLegalName({ given: d.given, middle: d.middle, family: d.family }, { given: res.given, family: res.family }, alpha2(res.country ?? '') || asStr(a.issuing_country ?? ''));
      if (nm === 'mismatch') return this.finish(c, a, 'identity_mismatch', { reason: 'name_mismatch', name: nm, dobMatched: true });
      if (nm === 'potential') return this.finish(c, a, 'needs_review', { reason: 'name_needs_review', name: nm, dobMatched: true, age: true });
      if (res.number) { // the document's own number, read by the provider: kept only as a one-way fingerprint and the last four characters
        const fp = this.fp(asStr(a.method), res.country || 'XX', res.number), mask = maskCredential(res.number);
        await c.query(`UPDATE idv_attempts SET credential_fp = $2, credential_mask = $3, issuing_country = COALESCE($4, issuing_country) WHERE id = $1`, [peek, fp, mask, alpha2(res.country ?? '') || null]);
        a.credential_fp = fp;
      }
      return this.finish(c, a, 'identity_verified', { name: nm, dobMatched: true, age: true, legalName: `${res.given.trim()} ${res.family.trim()}`.slice(0, 160) });
  }

  /** Didit's webhook. The signature proves who sent it; the DECISION is then fetched from Didit with our API key and that is what counts. Replays of one event are harmless. */
  async diditWebhook(headers: Record<string, string | string[] | undefined>, body: unknown): Promise<Out<{ status: IdvStatus }>> {
    const d = this.cfg.didit; if (!d || !body || typeof body !== 'object') return fail('NOT_FOUND');
    if (!verifyDiditSignature(body, headers, d.webhookSecret, this.clock())) return fail('INVALID_INPUT');
    const b = body as Record<string, unknown>, sid = typeof b.session_id === 'string' ? b.session_id : '', ev = typeof b.event_id === 'string' && b.event_id ? b.event_id : `${sid}:${String(b.status)}:${String(b.timestamp)}`;
    if (!sid || sid.length > 100) return fail('INVALID_INPUT');
    const found = await this.pool.query(`SELECT id FROM idv_attempts WHERE provider_session_id = $1`, [sid]); if (!found.rows[0]) return fail('NOT_FOUND');
    const decision = ['Approved', 'Declined', 'Abandoned', 'Expired', 'Kyc Expired'].includes(String(b.status)) ? await fetchDecision(this.http, d, sid) : null;
    if (['Approved', 'Declined', 'Abandoned', 'Expired', 'Kyc Expired'].includes(String(b.status)) && !decision) return fail('INTERNAL'); // Didit can retry: nothing is decided without the authoritative decision
    return this.tx('idv.didit', async (c) => {
      const r = await c.query(`SELECT * FROM idv_attempts WHERE id = $1 FOR UPDATE`, [asStr(found.rows[0]!.id)]); const a = r.rows[0] as Row | undefined; if (!a) return fail('NOT_FOUND');
      const seen = await c.query(`INSERT INTO idv_result_nonces (provider, nonce, attempt_id) VALUES ('didit',$1,$2) ON CONFLICT DO NOTHING RETURNING 1`, [ev, asStr(a.id)]);
      if (!seen.rows[0] || asStr(a.status) !== 'provider_pending' || !decision) return ok({ status: asStr(a.status) as IdvStatus });
      const m: Mapped = mapDecision(decision, sid);
      if (m.outcome === 'pending') return ok({ status: 'provider_pending' as IdvStatus });
      return this.settle(c, a, { ...m });
    });
  }

  private async finish(c: PgQueryable, a: Row, to: IdvStatus, x: { reason?: string; name?: NameMatch; dobMatched?: boolean; age?: boolean; legalName?: string }): Promise<Out<{ status: IdvStatus }>> {
    const id = asStr(a.id), userId = asStr(a.user_id);
    if (to === 'identity_verified') { // duplicate credential: the lock is on the fingerprint so two people cannot verify the same credential at once
      if (a.credential_fp) {
        await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [asStr(a.credential_fp)]);
        const dup = await c.query(`SELECT 1 FROM idv_attempts WHERE method = $1 AND credential_fp = $2 AND status = 'identity_verified' AND user_id <> $3`, [a.method, a.credential_fp, userId]);
        if (dup.rows[0]) return this.finish(c, a, 'verification_failed', { reason: 'duplicate_credential' });
      }
    }
    await c.query(`UPDATE idv_attempts SET status = $2, reason_code = $3, name_result = $4, dob_matched = $5, age_confirmed = $6, verified_at = CASE WHEN $2 = 'identity_verified' THEN now() END,
        sealed_details = NULL, sealed_iv = NULL, sealed_tag = NULL, updated_at = now() WHERE id = $1`, [id, to, x.reason ?? null, x.name ?? null, x.dobMatched ?? null, x.age === true]);
    if (to === 'identity_verified') {
      await c.query(`INSERT INTO identity_checks (user_id, status, method, provider, checks, verified_name, verified_at, decided_at, expires_at, requested_at)
          VALUES ($1,'verified','external_provider',$2, ARRAY['document_viewed_live','person_matches_document','name_matches_profile'], $3, now(), now(), now() + make_interval(years => $4::int), now())
          ON CONFLICT (user_id) DO UPDATE SET status='verified', method='external_provider', provider=EXCLUDED.provider, checks=EXCLUDED.checks, verified_name=EXCLUDED.verified_name, verified_at=now(), decided_at=now(),
            expires_at=EXCLUDED.expires_at, reason_code=NULL, reviewer_id=NULL, updated_at=now()`, [userId, asStr(a.provider_id), x.legalName, VERIFIED_YEARS]);
    }
    await verificationEvent(c, { userId, dimension: 'identity', subjectId: id, event: 'idv_' + to, from: 'provider_pending', to, actorId: null, reason: x.reason ?? null });
    return ok({ status: to });
  }

  async cancel(userId: string, id: string): Promise<Out<IdvView>> {
    return this.tx('idv.cancel', async (c) => {
      const r = await c.query(`UPDATE idv_attempts SET status = 'cancelled', sealed_details = NULL, sealed_iv = NULL, sealed_tag = NULL, updated_at = now() WHERE id = $1 AND user_id = $2 AND status IN ('details_submitted','provider_pending') RETURNING *`, [id, userId]);
      if (!r.rows[0]) { const x = await c.query(`SELECT * FROM idv_attempts WHERE id = $1 AND user_id = $2`, [id, userId]); return x.rows[0] ? ok(this.view(x.rows[0] as Row)) : fail('NOT_FOUND'); }
      await verificationEvent(c, { userId, dimension: 'identity', subjectId: id, event: 'idv_cancelled', from: 'provider_pending', to: 'cancelled', actorId: userId });
      return ok(this.view(r.rows[0] as Row));
    });
  }

  /** The person asks to verify again (a changed name or date of birth, or an expired check). The old result stops counting immediately. */
  async reverify(userId: string): Promise<Out<IdvView>> { return this.retire(userId, 're_verification_required', 'expired', 'idv_reverify'); }
  /** The person removes their verified identity. Their legal name leaves identity_checks too. */
  async revoke(userId: string): Promise<Out<IdvView>> { return this.retire(userId, 'revoked', 'withdrawn', 'idv_revoked_by_user'); }
  private retire(userId: string, to: IdvStatus, checkStatus: string, event: string): Promise<Out<IdvView>> {
    return this.tx(`idv.${to}`, async (c) => {
      const r = await c.query(`UPDATE idv_attempts SET status = $2, updated_at = now() WHERE user_id = $1 AND status = 'identity_verified' RETURNING *`, [userId, to]);
      if (!r.rows[0]) return fail('INVALID_STATE');
      await c.query(`UPDATE identity_checks SET status = $2, verified_name = CASE WHEN $2 = 'withdrawn' THEN NULL ELSE verified_name END, updated_at = now() WHERE user_id = $1 AND method = 'external_provider' AND status = 'verified'`, [userId, checkStatus]);
      await verificationEvent(c, { userId, dimension: 'identity', subjectId: asStr(r.rows[0].id), event, from: 'identity_verified', to, actorId: userId });
      return ok(this.view(r.rows[0] as Row));
    });
  }

  /** Retention: unverified attempts are deleted after 90 days; sealed details never outlive an attempt. */
  async purge(): Promise<number> {
    const r = await this.pool.query(`DELETE FROM idv_attempts WHERE status <> 'identity_verified' AND updated_at < now() - interval '90 days' RETURNING 1`);
    await this.pool.query(`DELETE FROM idv_result_nonces WHERE seen_at < now() - interval '2 days'`); // results older than 10 minutes are refused anyway
    return r.rows.length;
  }
}
