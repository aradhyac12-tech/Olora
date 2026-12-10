// Process entrypoint: config -> pool -> service -> app -> listen, with graceful shutdown. Run: npm run start
import { loadConfig } from './config.ts';
import { buildApp } from './app.ts';
import { IntroductionService } from '../introductions/service.ts';
import type { PgPool } from '../introductions/service.ts';
import { AuthService } from '../auth/service.ts';
import { supabaseVerifier } from '../auth/supabase.ts';
import { SearchService, pgSearchDeps } from '../search/service.ts';
import { jsonLogger } from '../introductions/logger.ts';
import { poolOptions, urlWarnings } from './dbConfig.ts';
import { UsernameService } from '../social/username.ts';
import { InstagramService, metaProvider, unifiedProvider } from '../social/instagram.ts';
import { ConnectionService } from '../social/connections.ts';
import { ProfileService } from '../social/profile.ts';
import { SafetyService } from '../social/safety.ts';
import { AccountService } from '../social/account.ts';
import { probeDb, DB_HINTS } from './dbHealth.ts';
import { PgRateLimiter } from '../social/pgRateLimit.ts';
import { loadTrustConfig } from '../trust/config.ts';
import { buildTrust } from '../trust/wire.ts';
import { AccountSecurityService } from '../auth/security.ts';
import { PasskeyService } from '../auth/passkeys.ts';
import { loadPasskeyConfig } from '../auth/config.ts';
import { runRetention } from '../growth/retention.ts';
import { scannerFromEnv, makeScannerMonitor } from '../university/scanner.ts';
import { EvidenceScanWorker } from '../university/scanWorker.ts';
import { registerExpectedJobs, listJobs } from '../university/jobs.ts';
import { checkPhase4Schema, makeSchemaReporter } from './phase4Schema.ts';
import { PolicyService } from '../account/policy.ts';
import { InboxService } from '../account/inbox.ts';
import { errFields } from '../introductions/logger.ts';
import { grantListedAdmins } from '../admin/grant.ts';

const cfg = loadConfig();
const trustCfg = loadTrustConfig();
const passkeyCfg = loadPasskeyConfig();
const pgName: string = 'pg';
const pg = await import(pgName);
const caPem = (process.env.DATABASE_CA_CERT ?? '').replace(/\\n/g, '\n').trim() || undefined; // the database's certificate authority (public); only used with DATABASE_SSL=verify
if (caPem && !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/.test(caPem)) { console.error('DATABASE_CA_CERT must be a PEM certificate'); process.exit(1); }
const pool = new pg.default.Pool(poolOptions(cfg.databaseUrl, cfg.databaseSsl, caPem)) as PgPool & { end(): Promise<void>; on(ev: 'error', fn: (e: Error) => void): unknown };
const logger = jsonLogger();
// An idle pooled connection can be closed by the pooler/network at any time. node-postgres emits 'error' on the pool for that;
// with no listener Node treats it as an uncaught exception and the whole API process dies.
pool.on('error', (e) => { const c = (e as { code?: unknown } | null)?.code; logger.warn('db.pool.idle_error', { errName: e?.name ?? 'unknown', errCode: typeof c === 'string' ? c : null }); });
for (const w of urlWarnings(cfg.databaseUrl)) logger.warn('db.config.warning', { hint: w });
// Probe once at boot so a bad DATABASE_URL shows up as ONE clear log line instead of silent "Server error." on every request. Does not stop the server.
const boot = await probeDb(pool);
if (boot.ok) logger.info('db.probe.ok'); else logger.error('db.probe.failed', { reason: boot.reason, errCode: boot.code, hint: DB_HINTS[boot.reason] });
const service = new IntroductionService(pool, { logger });
const auth = new AuthService(pool, { logger, oauthVerifier: cfg.supabase ? supabaseVerifier(cfg.supabase) : undefined, adminEmails: cfg.adminEmails });
// People who signed in with Google before their address was listed.
if (boot.ok) await grantListedAdmins(pool, cfg.adminEmails).then((n) => { if (n) logger.info('admin.granted', { count: n }); }, (e) => logger.error('admin.grant.failed', errFields(e)));
if (cfg.adminEmails.length === 0) logger.warn('admin.none_listed', { hint: 'Set ADMIN_EMAILS to the Google address of each administrator' });
const search = new SearchService(pgSearchDeps(pool));
const connections = new ConnectionService(pool, { logger });
const instagram = new InstagramService(pool, { logger, provider: cfg.instagram ? (cfg.instagram.configId ? unifiedProvider({ appId: cfg.instagram.appId, appSecret: cfg.instagram.appSecret, redirectUri: cfg.instagram.redirectUri, configId: cfg.instagram.configId }) : metaProvider({ ...cfg.instagram, webReturnUrl: cfg.webReturnUrl, appScheme: cfg.appScheme })) : null, webReturnUrl: cfg.webReturnUrl, appScheme: cfg.appScheme });
const safety = new SafetyService(pool, { logger });
const limiter = new PgRateLimiter(pool);
const social = { policy: new PolicyService(pool, { logger }), inbox: new InboxService(pool, { logger }), usernames: new UsernameService(pool, { logger }), instagram, connections, profile: new ProfileService(pool, { logger }), safety, account: new AccountService(pool, { logger }), intro: service, search, limiter,
  trust: buildTrust(pool, trustCfg, { connections, safety, intro: service, search, logger }) };
logger.info('trust.config', { mailProvider: trustCfg.mailer.name, identityReview: social.trust.capabilities.identityReview, requireVerifiedContact: trustCfg.requireVerifiedContact });
const accountSecurity = new AccountSecurityService(pool, trustCfg.mailer, auth, { logger, passwordSignup: cfg.passwordSignup });
const security = { security: accountSecurity, passkeys: new PasskeyService(accountSecurity, auth, passkeyCfg, { logger }) };
logger.info('security.config', { emailCodes: accountSecurity.emailCodes, passkeys: passkeyCfg?.rpId ?? null });
if (cfg.passwordSignup && !accountSecurity.emailCodes) logger.warn('signup.unverified', { hint: 'Email accounts are open but no mail provider is set, so addresses are not confirmed and passwords cannot be reset' });
// Housekeeping: durably end pending connections past their confirmation deadline (reads also treat them as ended, so this only tidies storage).
const pushLoop = setInterval(() => { void social.trust?.push?.dispatch(); }, 15_000); pushLoop.unref(); // new updates reach phones that are closed
// A new build on an old database fails in confusing ways ("a problem on our side"). Say so plainly in the log at start-up.
void (async () => {
  const need: Array<[string, string, string]> = [['people_finding', 'by_phone', '0031_contact_match_tokens'], ['notification_outbox', 'push_outcome', '0032_push_outcome'], ['notification_prefs', 'quiet_start', '0036_web_push'], ['affiliation_evidence', 'status', '0038_university_connect'], ['users', 'discovery_notice_pending', '0039_discovery_defaults'], ['education_records', 'department_id', '0040_education_hierarchy'], ['evidence_download_grants', 'grant_hash', '0041_evidence_single_use_grants']];
  try { const f = await pool.query(`SELECT 1 FROM pg_proc WHERE proname = 'wcim_norm_text'`); if (!f.rows.length) logger.error('db.migration_missing', { migration: '0037_search_text_normalize', function: 'wcim_norm_text', hint: 'apply database/migrations/0037_search_text_normalize.sql (or database/apply-0037.sql), then restart; people search fails until then' }); } catch (e) { logger.warn('db.migration_check_failed', errFields(e)); }
  for (const [t, c, m] of need) {
    try { const r = await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`, [t, c]); if (!r.rows.length) logger.error('db.migration_missing', { migration: m, table: t, column: c, hint: 'apply database/migrations/' + m + '.sql, then restart' }); }
    catch (e) { logger.warn('db.migration_check_failed', errFields(e)); }
  }
})();
const upkeep = () => { void social.trust?.finding?.maintain().catch((e) => logger.error('finding.upkeep.failed', errFields(e))); };
setTimeout(upkeep, 20_000).unref(); setInterval(upkeep, 5 * 60_000).unref(); // contact tokens and expired places: off the request path
const sweep = setInterval(() => { void connections.expireOverduePending(); }, 10 * 60_000); sweep.unref();
// Retention (docs/data-retention.md): once shortly after boot, then hourly. Idempotent, so several instances may run it.
const retention = () => { void runRetention(pool).catch((e) => logger.error('retention.failed', errFields(e))); };
setTimeout(retention, 30_000).unref(); setInterval(retention, 60 * 60_000).unref();
// University evidence (docs/PHASE4_UNIVERSITY_EVIDENCE_SECURITY.md). Uploads are quarantined until a REAL scanner clears them; with EVIDENCE_SCANNER unset nothing is ever cleared (fail closed) and the status below says so.
const scan = scannerFromEnv(process.env); if (scan.problem) { console.error(scan.problem); process.exit(1); }
const scanWorker = new EvidenceScanWorker(pool as never, { ring: trustCfg.evidenceKeyring ?? null, scanner: scan.scanner, logger });
logger.info('evidence.scanner', { scanner: scan.scanner.name, evidenceEnabled: trustCfg.evidenceKey != null });
const reportSchema = makeSchemaReporter(logger);
const phase4 = await checkPhase4Schema(pool as never).catch((e) => { logger.warn('db.migration_check_failed', errFields(e)); return null; });
if (phase4) { reportSchema(phase4); if (!phase4.ok) setInterval(() => { void checkPhase4Schema(pool as never).then(reportSchema).catch(() => undefined); }, 10 * 60_000).unref(); }
// With the schema incomplete the scanner is never presented as operational: no worker, no sweep. (A failed check is logged as a warning and does not block start-up.)
if (trustCfg.evidenceKey && (phase4 === null || phase4.ok)) {
  void registerExpectedJobs(pool as never).catch((e) => logger.error('jobs.register_failed', errFields(e)));
  // Explicit health check at start-up (version is recorded on every scanned file), then every tick feeds an outage monitor: scanner.down (warn), scanner.outage (error, alert on it), scanner.recovered.
  const scannerMonitor = makeScannerMonitor(logger, { remindMs: scan.scanner.name === 'clamd' ? 30 * 60_000 : 6 * 60 * 60_000 });
  void scan.scanner.available().then((s) => logger.info('evidence.scanner.health', { scanner: scan.scanner.name, ok: s.ok, engine: s.engine, version: s.version, code: s.code ?? null })).catch((e) => logger.warn('evidence.scanner.health_failed', errFields(e)));
  const scanTick = () => { void scanWorker.runOnce().then((r) => scannerMonitor(r.scannerAvailable, r.scannerAvailable ? undefined : 'scanner_unavailable')).catch((e) => { scannerMonitor(false, 'scan_tick_failed'); logger.error('evidence.scan.failed', errFields(e)); }); };
  setTimeout(scanTick, 15_000).unref(); setInterval(scanTick, 60_000).unref();
  const uniSweep = () => { void social.trust?.university.sweep().then((r) => { if (!r.ok) logger.error('uni.sweep.failed', { code: r.code }); }).catch((e) => logger.error('uni.sweep.failed', errFields(e))); };
  setTimeout(uniSweep, 45_000).unref(); setInterval(uniSweep, 60 * 60_000).unref(); // retention was never scheduled before Phase 4
  // Watchdog: a job that has not SUCCEEDED within twice its interval is logged as an error every 5 minutes (alert on 'job.overdue').
  const watchdog = () => { void listJobs(pool as never).then((js) => { for (const j of js) if (j.overdue) logger.error('job.overdue', { job: j.name, lastSuccessAt: j.lastSuccessAt, lastStatus: j.lastStatus, lastErrorCode: j.lastErrorCode }); }).catch((e) => logger.error('jobs.watchdog_failed', errFields(e))); };
  setTimeout(watchdog, 10 * 60_000).unref(); setInterval(watchdog, 5 * 60_000).unref();
}
if (!cfg.passwordSignup && !cfg.supabase) logger.warn('signup.closed', { hint: 'Nobody can create an account: set SUPABASE_URL and SUPABASE_ANON_KEY for Google sign-in, or PASSWORD_SIGNUP=true' });
const app = buildApp({ passwordSignup: cfg.passwordSignup, service, auth, search, social, security, sharedLimiter: limiter, corsOrigins: cfg.corsOrigins, sessionCookie: cfg.sessionCookie, trustProxy: cfg.trustProxy, ready: () => probeDb(pool), logger: { level: cfg.logLevel, redact: ['req.headers.authorization'] } });

const shutdown = async (sig: string) => {
  app.log.info({ sig }, 'shutting down');
  try { await app.close(); await pool.end(); process.exit(0); } catch { process.exit(1); }
};
process.on('SIGINT', () => void shutdown('SIGINT')); process.on('SIGTERM', () => void shutdown('SIGTERM'));
await app.listen({ port: cfg.port, host: cfg.host });
