// Terms acceptance. A signed-in person confirms they are 18 or older and accepts the current terms and privacy policy before using the app.
// The age confirmation is a self-declaration: it is not an age check and must never be presented as one.
import { noopLogger, errFields, type Logger } from '../introductions/logger.ts';
import { fail, isUuid, ok, type Out, type SocialPool } from '../social/db.ts';

/** Change together with the "Last updated" date in web/terms.html and web/privacy.html. A new value asks everyone to accept again. */
export const POLICY_VERSION = '2026-12-01';
export interface PolicyStatus { version: string; accepted: boolean }

export class PolicyService {
  private readonly pool: SocialPool;
  private readonly log: Logger;
  readonly version: string;
  /** Positive answers only. An acceptance of one version is never withdrawn, and deleting an account ends its sessions first. */
  private readonly known = new Set<string>();
  constructor(pool: SocialPool, opts: { logger?: Logger; version?: string } = {}) { this.pool = pool; this.log = opts.logger ?? noopLogger; this.version = opts.version ?? POLICY_VERSION; }

  /** Throws when the database cannot answer, so the caller fails closed. */
  async accepted(userId: string): Promise<boolean> {
    if (this.known.has(userId)) return true;
    const { rows } = await this.pool.query('SELECT 1 FROM policy_acceptances WHERE user_id = $1 AND version = $2', [userId, this.version]);
    if (rows.length === 0) return false;
    if (this.known.size >= 10_000) this.known.clear();
    this.known.add(userId);
    return true;
  }

  async status(userId: string): Promise<Out<PolicyStatus>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    try { return ok({ version: this.version, accepted: await this.accepted(userId) }); }
    catch (e) { this.log.error('policy.status.error', errFields(e)); return fail('INTERNAL'); }
  }

  /** The caller must name the version they were shown: accepting an out-of-date text is refused. */
  async accept(userId: string, version: string): Promise<Out<PolicyStatus>> {
    if (!isUuid(userId)) return fail('NOT_FOUND');
    if (version !== this.version) return fail('INVALID_STATE');
    try {
      await this.pool.query('INSERT INTO policy_acceptances (user_id, version, adult_confirmed) VALUES ($1,$2,true) ON CONFLICT (user_id, version) DO NOTHING', [userId, version]);
      return ok({ version: this.version, accepted: true });
    } catch (e) { this.log.error('policy.accept.error', errFields(e)); return fail('INTERNAL'); }
  }
}
