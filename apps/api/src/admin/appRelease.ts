// App releases (administrators): upload an Android app file (APK) and tell installed apps a newer one exists.
//  - The file never passes through this server. It asks storage for a one-time upload link, the administrator's browser sends the file there,
//    and then the administrator publishes it: the server checks the file is really in storage and records version and build.
//  - Administrators only; everyone else gets "not found". Every publish is written to the audit log.
//  - APKForge can publish by itself: it says where a finished build lies, and this server fetches the file and believes only the signature in it (apkFile.ts).
//  - A published build number must be higher than every earlier one, so an old file can never replace a newer one.
import { asStr, fail, ok, type Out, type SocialPool } from '../social/db.ts';
import { BaseService, hasRole, iso, trustAudit, validIds } from '../trust/common.ts';
import type { Logger } from '../introductions/logger.ts';
import { readFileSync } from 'node:fs';
import { readApk } from './apkFile.ts';

export interface ApkStorage { url: string; serviceKey: string; bucket: string }
export interface ReleaseItem { build: number; version: string; url: string; sizeBytes: number; notes: string; createdAt: string }
type Fetcher = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array<ArrayBuffer>; redirect?: 'error'; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(n: string): string | null }; json(): Promise<unknown>; body?: ReadableStream<Uint8Array<ArrayBuffer>> | null }>;
const MIN_APK_BYTES = 1_000_000, MAX_APK_BYTES = 80_000_000, PACK = 'com.heyolora.app';
/** Where APKForge keeps finished builds: its storage since 2026-12-29, and the one before it. The address alone proves nothing; it only stops this server from being sent elsewhere. */
export const FORGE_FILES = /^https:\/\/(?:wyemhakcjbbxqkiixdto|zqibtjfjyvekouyhhezn)\.supabase\.co\/storage\/v1\/object\/sign\/build-artifacts\/[A-Za-z0-9/_.-]{10,200}\.apk\?token=[A-Za-z0-9_.-]{20,2000}$/;
export type ForgeAnswer = { state: 'published' | 'already' | 'refused'; build?: number; version?: string; why?: string };
const ourKeys = (): string[] => (JSON.parse(readFileSync(new URL('../../../../android-signing.json', import.meta.url), 'utf8')) as { sha256: string[] }).sha256.map((x) => x.replace(/:/g, '').toUpperCase());
const row = (r: Record<string, unknown>): ReleaseItem => ({ build: Number(r.build), version: asStr(r.version), url: asStr(r.url), sizeBytes: Number(r.size_bytes), notes: asStr(r.notes), createdAt: iso(r.created_at)! });

export class AppReleaseService extends BaseService {
  private readonly storage: ApkStorage | null; private readonly http: Fetcher; private fetching = false; private readonly keys: string[];
  constructor(pool: SocialPool, storage: ApkStorage | null, logger?: Logger, http?: Fetcher, keys?: string[]) {
    super(pool, logger); this.storage = storage; this.keys = keys ?? ourKeys(); this.http = http ?? ((u, i) => fetch(u, i as RequestInit) as unknown as ReturnType<Fetcher>);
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

  /** APKForge finished a build. `url` is its private, short-lived link. Answers what happened, so that APKForge can show it. */
  fromForge(url: string): Promise<Out<ForgeAnswer>> {
    const no = (why: string, more: Partial<ForgeAnswer> = {}): Out<ForgeAnswer> => { this.log.warn('appRelease.forge.refused', { why }); return ok({ state: 'refused', why, ...more }); };
    return this.guard('appRelease.forge', async () => {
      if (!this.storage) return fail('DELIVERY_UNAVAILABLE'); if (!FORGE_FILES.test(url) || url.includes('..')) return fail('INVALID_INPUT'); if (this.fetching) return fail('RATE_LIMITED'); // one file at a time: the server is small
      this.fetching = true;
      try {
        const r = await this.http(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) }).catch(() => null); if (!r?.ok || !r.body) return no('not_reachable');
        if (Number(r.headers.get('content-length') ?? 0) > MAX_APK_BYTES) return no('too_big'); const parts: Uint8Array<ArrayBuffer>[] = []; let n = 0;
        for await (const c of r.body as unknown as AsyncIterable<Uint8Array<ArrayBuffer>>) { n += c.length; if (n > MAX_APK_BYTES) return no('too_big'); parts.push(c); } if (n < MIN_APK_BYTES) return no('not_an_app');
        const file = Buffer.concat(parts); parts.length = 0; const read = readApk(file, this.keys); if (!read.ok) return no(read.why); const { pack, build, version } = read.apk, about = { build, version };
        if (pack !== PACK) return no('other_app'); if (!/^\d+(\.\d+){0,3}([-+][0-9A-Za-z.-]{1,20})?$/.test(version) || version.length > 30) return no('version', { build });
        const newest = await this.pool.query(`SELECT build FROM app_releases ORDER BY build DESC LIMIT 1`), last = Number(newest.rows[0]?.build ?? 0); if (build === last) return ok({ state: 'already', ...about }); if (build < last) return no('not_newer', about);
        const s = this.storage; await this.http(`${s.url}/storage/v1/bucket`, { method: 'POST', headers: this.auth(), body: JSON.stringify({ id: s.bucket, name: s.bucket, public: true, file_size_limit: 300 * 1024 * 1024 }) }).catch(() => null);
        const up = await this.http(`${s.url}/storage/v1/object/${s.bucket}/${this.path(build)}`, { method: 'POST', headers: { ...this.auth(), 'Content-Type': 'application/vnd.android.package-archive', 'x-upsert': 'true' }, body: file, signal: AbortSignal.timeout(90_000) }); if (!up.ok) { this.log.error('appRelease.forge.storage', { status: up.status }); return fail('DELIVERY_UNAVAILABLE'); }
        const ins = await this.pool.query(`INSERT INTO app_releases (build, version, url, size_bytes) VALUES ($1,$2,$3,$4) ON CONFLICT (build) DO NOTHING RETURNING build`, [build, version, this.publicUrl(build), file.length]);
        if (ins.rows[0]) await trustAudit(this.pool, 'app_release_published', null, 'app_release', null, { build, version, by: 'apkforge' }); return ok({ state: 'published', ...about });
      } finally { this.fetching = false; }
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
