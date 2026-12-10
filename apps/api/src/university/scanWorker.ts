// The evidence scan worker and the key re-encryption job. The only code that may change scan state (the database refuses anyone else: see migration 0044).
import { BaseService, trustAudit, verificationEvent } from '../trust/common.ts';
import type { PgQueryable } from '../graph/pgStore.ts';
import { asStr, withTx, type SocialPool } from '../social/db.ts';
import { errFields, type Logger } from '../introductions/logger.ts';
import { inspect, open, parseKeyring, refusal, seal, sha256Hex, sniff, type Keyring } from './evidence.ts';
import type { ScannerAdapter, ScanVerdict } from './scanner.ts';
import { reportJob } from './jobs.ts';

export const MAX_SCAN_ATTEMPTS = 5, LEASE_SECONDS = 300, SCAN_TIMEOUT_MS = 30_000;
const asWorker = (c: PgQueryable) => c.query(`SELECT set_config('olora.scan_worker', '1', true)`);
const ev = (c: PgQueryable, id: string, from: string, to: string, attempt: number, engine: string | null, version: string | null, detail: string | null) =>
  c.query(`INSERT INTO evidence_scan_events (evidence_id, from_status, to_status, attempt, engine, engine_version, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, from, to, attempt, engine, version, detail?.slice(0, 200) ?? null]);

export interface ScanRunResult { scannerAvailable: boolean; claimed: number; clean: number; rejected: number; retried: number; failed: number }
export class EvidenceScanWorker extends BaseService {
  private readonly ring: Keyring | null; private readonly scanner: ScannerAdapter;
  constructor(pool: SocialPool, o: { ring: Keyring | null; scanner: ScannerAdapter; logger?: Logger }) { super(pool, o.logger); this.ring = o.ring; this.scanner = o.scanner; }

  async runOnce(limit = 10): Promise<ScanRunResult> {
    const out: ScanRunResult = { scannerAvailable: false, claimed: 0, clean: 0, rejected: 0, retried: 0, failed: 0 };
    const st = await this.scanner.available();
    out.scannerAvailable = st.ok;
    if (!st.ok || !this.ring) { // FAIL CLOSED: nothing is claimed, nothing is cleared, everything stays quarantined
      this.log.warn('evidence.scan.unavailable', { code: st.code ?? (this.ring ? null : 'no_evidence_key') });
      await reportJob(this.pool, 'evidence_scan', 120, { ok: false, errorCode: st.code ?? 'no_evidence_key', details: { scannerAvailable: false, engine: st.engine } });
      return out;
    }
    const ring = this.ring;
    // leases that expired (a worker died mid-scan) go back to the queue
    await withTx(this.pool, async (c) => {
      await asWorker(c);
      const r = await c.query(`UPDATE affiliation_evidence SET scan_status = 'quarantined', scan_lease_until = NULL WHERE scan_status = 'scanning' AND scan_lease_until < now() RETURNING id, scan_attempts`);
      for (const x of r.rows) await ev(c, asStr(x.id), 'scanning', 'quarantined', Number(x.scan_attempts), null, null, 'lease_expired');
    });
    const claimed = await withTx(this.pool, async (c) => {
      await asWorker(c);
      const r = await c.query(`SELECT id FROM affiliation_evidence WHERE scan_status = 'quarantined' AND blob IS NOT NULL AND (scan_next_at IS NULL OR scan_next_at <= now()) ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED`, [limit]);
      const rows: Array<{ id: string; attempt: number }> = [];
      for (const x of r.rows) {
        const u = await c.query(`UPDATE affiliation_evidence SET scan_status = 'scanning', scan_attempts = scan_attempts + 1, scan_lease_until = now() + make_interval(secs => $2) WHERE id = $1 RETURNING scan_attempts`, [asStr(x.id), LEASE_SECONDS]);
        await ev(c, asStr(x.id), 'quarantined', 'scanning', Number(u.rows[0]!.scan_attempts), st.engine, st.version, null);
        rows.push({ id: asStr(x.id), attempt: Number(u.rows[0]!.scan_attempts) });
      }
      return rows;
    });
    out.claimed = claimed.length;
    for (const k of claimed) {
      try {
        const verdict = await this.verdictFor(k.id, ring, st.engine, st.version);
        const kind = await this.complete(k.id, k.attempt, verdict);
        if (kind === 'clean') out.clean++; else if (kind === 'rejected') out.rejected++; else if (kind === 'retry') out.retried++; else out.failed++;
      } catch (e) { // never swallowed: logged with the error code, the lease expires and the row returns to the queue
        out.failed++; this.log.error('evidence.scan.item_failed', { id: k.id, ...errFields(e) });
      }
    }
    await reportJob(this.pool, 'evidence_scan', 120, { ok: out.failed === 0, processed: out.claimed, succeeded: out.clean + out.rejected, failed: out.failed + out.retried, errorCode: out.failed ? 'item_failed' : null, details: { scannerAvailable: true, engine: st.engine, version: st.version } });
    return out;
  }

  /** Decrypt, re-validate the bytes (never trust the stored claim), then ask the scanner. */
  private async verdictFor(id: string, ring: Keyring, engine: string, version: string | null): Promise<ScanVerdict> {
    const r = await this.pool.query(`SELECT user_id, blob, iv, auth_tag, key_version, content_sha256 FROM affiliation_evidence WHERE id = $1`, [id]);
    const x = r.rows[0]; if (!x || x.blob === null) return { kind: 'error', engine, version, code: 'content_missing', retryable: false };
    const key = ring.get(Number(x.key_version)); if (!key) return { kind: 'error', engine, version, code: 'key_version_unavailable', retryable: false };
    let bytes: Buffer;
    try { bytes = open(key, { blob: x.blob as Buffer, iv: x.iv as Buffer, tag: x.auth_tag as Buffer }, `${asStr(x.user_id)}:${id}`); } catch { return { kind: 'error', engine, version, code: 'decrypt_failed', retryable: false }; }
    if (sha256Hex(bytes) !== asStr(x.content_sha256)) return { kind: 'error', engine, version, code: 'integrity_mismatch', retryable: false };
    const mime = sniff(bytes); const bad = mime ? refusal(inspect(bytes, mime)) : 'unknown_type';
    if (bad) return { kind: 'infected', engine, version: version ?? 'n/a', signature: `validation:${bad}` }; // refused as unsafe or malformed, without needing a scanner opinion
    return this.scanner.scan(bytes, { timeoutMs: SCAN_TIMEOUT_MS });
  }

  /** Applies ONE verdict. Idempotent: if the row is no longer 'scanning' (another worker finished it), nothing changes. */
  async complete(id: string, attempt: number, v: ScanVerdict): Promise<'clean' | 'rejected' | 'retry' | 'failed' | 'skipped'> {
    return withTx(this.pool, async (c) => {
      await asWorker(c);
      const cur = await c.query(`SELECT user_id, education_record_id, status FROM affiliation_evidence WHERE id = $1 AND scan_status = 'scanning' FOR UPDATE`, [id]);
      const row = cur.rows[0]; if (!row) return 'skipped' as const;
      if (v.kind === 'clean') {
        await c.query(`UPDATE affiliation_evidence SET scan_status = 'clean', scan_engine = $2, scan_engine_version = $3, scanned_at = now(), scan_error_code = NULL, scan_lease_until = NULL WHERE id = $1`, [id, v.engine, v.version]);
        await ev(c, id, 'scanning', 'clean', attempt, v.engine, v.version, null); return 'clean' as const;
      }
      if (v.kind === 'infected') {
        await c.query(`UPDATE affiliation_evidence SET scan_status = 'rejected', scan_engine = $2, scan_engine_version = $3, scanned_at = now(), scan_signature = $4, scan_lease_until = NULL,
            status = CASE WHEN status IN ('portal_evidence_submitted','document_review_pending') THEN 'rejected' ELSE status END,
            reason_code = CASE WHEN status IN ('portal_evidence_submitted','document_review_pending') THEN 'malware_detected' ELSE reason_code END, assigned_to = NULL,
            blob = NULL, iv = NULL, auth_tag = NULL WHERE id = $1`, [id, v.engine, v.version, v.signature.slice(0, 150)]);
        await c.query(`UPDATE evidence_download_grants SET used_at = now() WHERE evidence_id = $1 AND used_at IS NULL`, [id]); // outstanding grants die with the file
        await c.query(`UPDATE education_records SET verification_level = 'self_declared', updated_at = now() WHERE id = $1 AND verification_level = 'document_review_pending'`, [asStr(row.education_record_id)]);
        await ev(c, id, 'scanning', 'rejected', attempt, v.engine, v.version, v.signature);
        await verificationEvent(c, { userId: asStr(row.user_id), dimension: 'affiliation', subjectId: id, event: 'scan_rejected', from: asStr(row.status), to: 'rejected', actorId: null, reason: 'malware_detected' });
        await trustAudit(c, 'evidence_scan_rejected', null, 'evidence', id, {}); return 'rejected' as const;
      }
      const permanent = !v.retryable || attempt >= MAX_SCAN_ATTEMPTS;
      if (permanent) {
        await c.query(`UPDATE affiliation_evidence SET scan_status = 'scan_failed', scan_error_code = $2, scan_engine = COALESCE($3, scan_engine), scan_lease_until = NULL WHERE id = $1`, [id, v.code, v.engine]);
        await ev(c, id, 'scanning', 'scan_failed', attempt, v.engine, v.version, v.code); return 'failed' as const;
      }
      await c.query(`UPDATE affiliation_evidence SET scan_status = 'quarantined', scan_error_code = $2, scan_lease_until = NULL, scan_next_at = now() + make_interval(mins => $3) WHERE id = $1`, [id, v.code, 2 ** attempt]);
      await ev(c, id, 'scanning', 'quarantined', attempt, v.engine, v.version, v.code); return 'retry' as const;
    });
  }

  /** Operator action for a permanently failed scan (for example after the scanner is repaired). Never marks anything clean. */
  async requeueFailed(id: string): Promise<boolean> { return requeueScanFailed(this.pool, id); }
}

// ---- key rotation: re-encrypt evidence under the current key version, verified, restartable, idempotent.
export interface RotationResult { remaining: number; rotated: number; failed: number; /** at most 20 ids of rows that could not be rotated, with a code (never content) */ failures: Array<{ id: string; code: string }>; currentVersion: number }
export const MAX_ROTATION_BATCH = 200;
/** Re-encrypts up to `limit` rows from an older key version to the current one. Operator-triggered (POST /v1/university/admin/rekey): never scheduled, never deletes a key.
 *  Per row: lock (FOR UPDATE SKIP LOCKED, so two runs never touch the same row), open under the OLD key, check the content hash, seal under the CURRENT key, open that again and
 *  compare the hash, and only then replace the old ciphertext, all in one transaction. A row that fails keeps its old ciphertext untouched. Restartable and idempotent. */
export async function rotateEvidenceKeys(pool: SocialPool, ring: Keyring, log: Logger, limit = 50, actorId: string | null = null): Promise<RotationResult> {
  const cap = Math.max(1, Math.min(MAX_ROTATION_BATCH, Math.floor(limit)));
  const out: RotationResult = { rotated: 0, failed: 0, remaining: 0, failures: [], currentVersion: ring.current };
  const tried = new Set<string>(); let attempts = 0;
  // Bounded work: at most `cap` rows rotated, and at most 3x`cap` attempts, so a few permanently bad rows cannot starve the rest nor make one run unbounded.
  while (out.rotated < cap && attempts < cap * 3) {
    const ids = (await pool.query(`SELECT id FROM affiliation_evidence WHERE blob IS NOT NULL AND key_version < $1 AND NOT (id = ANY($3::uuid[])) ORDER BY created_at LIMIT $2`, [ring.current, Math.min(cap - out.rotated, cap * 3 - attempts), [...tried]])).rows.map((r) => asStr(r.id));
    if (!ids.length) break;
    for (const id of ids) {
      tried.add(id); attempts++;
      try {
        const done = await withTx(pool, async (c) => {
          const r = await c.query(`SELECT user_id, blob, iv, auth_tag, key_version, content_sha256 FROM affiliation_evidence WHERE id = $1 AND blob IS NOT NULL AND key_version < $2 FOR UPDATE SKIP LOCKED`, [id, ring.current]);
          const x = r.rows[0]; if (!x) return false; // already rotated (or being rotated) by a concurrent run: idempotent
          const oldKey = ring.get(Number(x.key_version)); if (!oldKey) throw Object.assign(new Error('old key version is not in the keyring'), { code: 'key_version_unavailable' });
          const aad = `${asStr(x.user_id)}:${id}`;
          let plain: Buffer; try { plain = open(oldKey, { blob: x.blob as Buffer, iv: x.iv as Buffer, tag: x.auth_tag as Buffer }, aad); } catch { throw Object.assign(new Error('could not decrypt under the recorded key version'), { code: 'decrypt_failed' }); }
          if (sha256Hex(plain) !== asStr(x.content_sha256)) throw Object.assign(new Error('content hash mismatch before re-encryption'), { code: 'integrity_mismatch' });
          const fresh = seal(ring.get(ring.current)!, plain, aad);
          let back: Buffer; try { back = open(ring.get(ring.current)!, fresh, aad); } catch { throw Object.assign(new Error('verification after re-encryption failed'), { code: 'verify_failed' }); }
          if (sha256Hex(back) !== asStr(x.content_sha256)) throw Object.assign(new Error('verification after re-encryption failed'), { code: 'verify_failed' });
          await c.query(`UPDATE affiliation_evidence SET blob = $2, iv = $3, auth_tag = $4, key_version = $5 WHERE id = $1 AND key_version = $6`, [id, fresh.blob, fresh.iv, fresh.tag, ring.current, Number(x.key_version)]);
          await c.query(`INSERT INTO evidence_access_log (evidence_id, actor_id, action) VALUES ($1, $2, 'rekey')`, [id, actorId]);
          return true;
        });
        if (done) out.rotated++;
      } catch (e) { out.failed++; const code = String((e as { code?: unknown }).code ?? 'rotation_error'); if (out.failures.length < 20) out.failures.push({ id, code }); log.error('evidence.rotation.item_failed', { id, code, ...errFields(e) }); }
      if (out.rotated >= cap) break;
    }
  }
  out.remaining = Number((await pool.query(`SELECT count(*)::int AS n FROM affiliation_evidence WHERE blob IS NOT NULL AND key_version < $1`, [ring.current])).rows[0]!.n);
  await reportJob(pool, 'evidence_key_rotation', 86_400 * 31, { ok: out.failed === 0, processed: out.rotated + out.failed, succeeded: out.rotated, failed: out.failed, errorCode: out.failed ? 'item_failed' : null,
    details: { remaining: out.remaining, currentVersion: ring.current, failures: out.failures } });
  return out;
}

/** For each key version still in the keyring: how many stored files need it. A version may be retired from the environment only when `safeToRetire` is true.
 *  Counts every row that still holds a ciphertext (including quarantined, rejected and held ones). Never returns key material. */
export async function keyRetirementReport(pool: SocialPool, ring: Keyring): Promise<{ currentVersion: number; versions: Array<{ version: number; inKeyring: boolean; filesNeedingIt: number; safeToRetire: boolean }>; unknownVersionsInUse: number[] }> {
  const rows = (await pool.query(`SELECT key_version, count(*)::int AS n FROM affiliation_evidence WHERE blob IS NOT NULL GROUP BY 1 ORDER BY 1`)).rows;
  const used = new Map(rows.map((r) => [Number(r.key_version), Number(r.n)]));
  return { currentVersion: ring.current,
    versions: ring.versions().map((v) => ({ version: v, inKeyring: true, filesNeedingIt: used.get(v) ?? 0, safeToRetire: v < ring.current && (used.get(v) ?? 0) === 0 })),
    unknownVersionsInUse: [...used.keys()].filter((v) => !ring.get(v)).sort((a, b) => a - b) };
}

/** The one legal way back from scan_failed: quarantined with attempts reset (the database allows nothing else). Never marks anything clean. */
export async function requeueScanFailed(pool: SocialPool, id: string): Promise<boolean> {
  return withTx(pool, async (c) => {
    await asWorker(c);
    const r = await c.query(`UPDATE affiliation_evidence SET scan_status = 'quarantined', scan_attempts = 0, scan_next_at = NULL, scan_error_code = NULL WHERE id = $1 AND scan_status = 'scan_failed' AND blob IS NOT NULL RETURNING id`, [id]);
    if (r.rows.length) await ev(c, id, 'scan_failed', 'quarantined', 0, null, null, 'operator_requeue');
    return r.rows.length === 1;
  });
}
