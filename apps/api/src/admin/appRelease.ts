// App releases (administrators): upload an Android app file (APK) and tell installed apps a newer one exists.
//  - The file never passes through this server. It asks storage for a one-time upload link, the administrator's browser sends the file there,
//    and then the administrator publishes it: the server checks the file is really in storage and records version and build.
//  - Administrators only; everyone else gets "not found". Every publish is written to the audit log.
//  - A published build number must be higher than every earlier one, so an old file can never replace a newer one.
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, hasRole, iso, trustAudit, validIds } from '../trust/common.ts';
import type { Logger } from '../introductions/logger.ts';

export interface ApkStorage { url: string; serviceKey: string; bucket: string }
export interface ReleaseItem { build: number; version: string; url: string; sizeBytes: number; notes: string; createdAt: string }
type Fetcher = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; headers: { get(n: string): string | null }; json(): Promise<unknown> }>;
const MIN_APK_BYTES = 1_000_000;
const row = (r: Record<string, unknown>): ReleaseItem => ({ build: Number(r.build), version: asStr(r.version), url: asStr(r.url), sizeBytes: Number(r.size_bytes), notes: asStr(r.notes), createdAt: iso(r.created_at)! });

export class AppReleaseService extends BaseService {
  private readonly storage: ApkStorage | null; private readonly http: Fetcher;
  constructor(pool: SocialPool, storage: ApkStorage | null, logger?: Logger, http?: Fetcher) {
    super(pool, logger); this.storage = storage; this.http = http ?? ((u, i) => fetch(u, i as RequestInit) as unknown as ReturnType<Fetcher>);
  }
  get enabled(): boolean { return this.storage !== null; }
  private path(build: number): string { return `olora-${build}.apk`; }
  private publicUrl(build: number): string { const s = this.storage!; return `${s.url}/storage/v1/object/public/${s.bucket}/${this.path(build)}`; }
  private auth(): Record<string, string> { const s = this.storage!; return { Authorization: `Bearer ${s.serviceKey}`, apikey: s.serviceKey, 'Content-Type': 'application/json' }; }

  /** A one-time link the administrator's browser uploads the file to. */
  ticket(actorId: string, build: number): Promise<Out<{ uploadUrl: string; path: string }>> {
    if (!validIds(actorId) || !Number.isInteger(build) || build < 1) return Promise.resolve(fail('INVALID_INPUT'));
    return this.guard('appRelease.ticket', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      if (!this.storage) return fail('DELIVERY_UNAVAILABLE');
      const s = this.storage;
      const max = await this.pool.query(`SELECT COALESCE(MAX(build), 0) AS m FROM app_releases`);
      if (build <= Number(max.rows[0]?.m ?? 0)) return fail('INVALID_STATE');
      // The bucket is public-read so apps can download without signing in. Creating it twice is harmless.
      await this.http(`${s.url}/storage/v1/bucket`, { method: 'POST', headers: this.auth(), body: JSON.stringify({ id: s.bucket, name: s.bucket, public: true, file_size_limit: 300 * 1024 * 1024 }) }).catch(() => null);
      const r = await this.http(`${s.url}/storage/v1/object/upload/sign/${s.bucket}/${this.path(build)}`, { method: 'POST', headers: { ...this.auth(), 'x-upsert': 'true' }, body: '{}' });
      if (!r.ok) { this.log.error('appRelease.ticket.storage', { status: r.status }); return fail('DELIVERY_UNAVAILABLE'); }
      const j = (await r.json()) as { url?: unknown };
      if (typeof j.url !== 'string' || !j.url.startsWith('/')) return fail('DELIVERY_UNAVAILABLE');
      return ok({ uploadUrl: `${s.url}/storage/v1${j.url}`, path: this.path(build) });
    });
  }

  /** Record the uploaded file as a release, after checking it is in storage. */
  publish(actorId: string, input: { build: number; version: string; notes: string }): Promise<Out<ReleaseItem>> {
    if (!validIds(actorId)) return Promise.resolve(fail('NOT_FOUND'));
    return this.guard('appRelease.publish', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      if (!this.storage) return fail('DELIVERY_UNAVAILABLE');
      const url = this.publicUrl(input.build);
      const head = await this.http(url, { method: 'HEAD' }).catch(() => null);
      if (!head || !head.ok) return fail('NOT_FOUND');
      const size = Number(head.headers.get('content-length') ?? 0);
      if (!Number.isFinite(size) || size < MIN_APK_BYTES) return fail('INVALID_INPUT');
      const max = await this.pool.query(`SELECT COALESCE(MAX(build), 0) AS m FROM app_releases`);
      if (input.build <= Number(max.rows[0]?.m ?? 0)) return fail('INVALID_STATE');
      const ins = await this.pool.query(`INSERT INTO app_releases (build, version, url, size_bytes, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING build, version, url, size_bytes, notes, created_at`,
        [input.build, input.version, url, size, input.notes.trim(), actorId]);
      await trustAudit(this.pool, 'app_release_published', actorId, 'app_release', null, { build: input.build, version: input.version });
      return ok(row(ins.rows[0] ?? {}));
    });
  }

  /** The newest release, for installed apps. */
  latest(): Promise<Out<{ release: ReleaseItem | null }>> {
    return this.guard('appRelease.latest', async () => {
      const { rows } = await this.pool.query(`SELECT build, version, url, size_bytes, notes, created_at FROM app_releases ORDER BY build DESC LIMIT 1`);
      return ok({ release: rows[0] ? row(rows[0]) : null });
    });
  }

  /** What an administrator sees: recent releases and whether uploading is set up. */
  list(actorId: string): Promise<Out<{ enabled: boolean; releases: ReleaseItem[] }>> {
    if (!validIds(actorId)) return Promise.resolve(fail('NOT_FOUND'));
    return this.guard('appRelease.list', async () => {
      if (!(await hasRole(this.pool, actorId, 'admin'))) return fail('NOT_FOUND');
      const { rows } = await this.pool.query(`SELECT build, version, url, size_bytes, notes, created_at FROM app_releases ORDER BY build DESC LIMIT 10`);
      return ok({ enabled: this.enabled, releases: rows.map(row) });
    });
  }
}
