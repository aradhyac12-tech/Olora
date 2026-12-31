// Mandatory disposable-database guard for every destructive test harness (run-pgstore-tests.sh, run-e2e.sh, run-db-tests.sh).
// Those scripts roll the schema back with the *.down.sql files, so pointing them at a real database destroys it.
// The guard runs BEFORE any SQL is sent. Anything it cannot positively verify as disposable is refused.
//
// CLI: node database/db-safety-guard.ts            (reads DATABASE_URL)
// Exit codes: 0 = verified disposable, 4 = REFUSED (never a pass, never "NOT RUN": the harness must stop).
// Passwords are never printed.

export type GuardVerdict =
  | { ok: true; kind: 'local' | 'remote-confirmed'; target: string }
  | { ok: false; reason: string };

// Hosts of managed or production database providers. Refused even if the database name looks disposable and even if confirmed.
const PRODUCTION_HOST_PATTERNS: RegExp[] = [
  /(^|\.)supabase\.(co|com|net)$/i,
  /(^|\.)pooler\.supabase\.com$/i,
  /(^|\.)rds\.amazonaws\.com$/i,
  /(^|\.)neon\.tech$/i,
  /(^|\.)render\.com$/i,
  /(^|\.)railway\.app$/i,
  /(^|\.)fly\.dev$/i,
  /(^|\.)herokuapp\.com$/i,
  /(^|\.)compute-1\.amazonaws\.com$/i,
  /(^|\.)database\.azure\.com$/i,
  /(^|\.)cloud\.google\.com$/i,
  /(^|\.)aivencloud\.com$/i,
  /(^|\.)ondigitalocean\.com$/i,
  /(^|\.)planetscale\.com$/i,
  /(^|\.)cockroachlabs\.cloud$/i,
  /(^|\.)timescaledb\.io$/i,
  /(^|\.)elephantsql\.com$/i,
  /(^|\.)heyolora\.com$/i,
];
// A word such as "prod" anywhere in the host or database name is refused outright.
const PRODUCTION_WORD = /(^|[^a-z0-9])(prod|production|live|primary|master|main)([^a-z0-9]|$)/i;
// The database name must contain one of these as a whole delimited token ("contest" and "attest" do not count).
const DISPOSABLE_TOKEN = /(^|[_\-.])(test|tests|ci|tmp|temp|throwaway|disposable|scratch|e2e|sandbox)($|[_\-.0-9])/i;
// Environment variables that hold a real database URL somewhere in this project or its hosting. The target may never equal one.
const PROTECTED_ENV = ['PRODUCTION_DATABASE_URL', 'PROD_DATABASE_URL', 'DATABASE_URL_PRODUCTION', 'SUPABASE_DB_URL', 'DIRECT_URL', 'POSTGRES_URL', 'POSTGRES_URL_NON_POOLING', 'RENDER_DATABASE_URL'];
// libpq URL parameters that silently redirect the connection to a different server or database than the URL shows.
const REDIRECTING_PARAMS = ['host', 'hostaddr', 'dbname', 'service', 'servicefile', 'passfile', 'user', 'target_session_attrs', 'options'];

/** Canonical DNS name: percent-decoded once, lower-case, bracket-free, and with the root-label dot removed ("db.x.co." and "db.x.co" are the same host). Returns an error string for anything ambiguous. */
export function canonicalHost(rawHost: string): { host: string } | { error: string } {
  let h: string;
  try { h = decodeURIComponent(rawHost); } catch { return { error: 'the host is not valid percent-encoding' }; }
  if (/%/.test(h)) return { error: 'the host is encoded more than once' };
  if (/[\s\u0000-\u001f\u007f\\\/@?#]/.test(h)) return { error: 'the host contains forbidden characters' };
  h = h.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (/\.\.|^\./.test(h)) return { error: 'the host has an empty DNS label' };
  h = h.replace(/\.$/, '');
  if (h === '') return { error: 'DATABASE_URL has no host (a Unix-socket or defaulted host cannot be verified)' };
  return { host: h };
}
const LOOPBACK_V6 = /^(0{1,4}:){7}0{0,3}1$|^::1$|^0{0,4}::0{0,3}1$/;
/** Only unambiguous loopback spellings count as local; short forms such as 127.1 or 2130706433 are treated as remote (and so need an exact confirmation). */
export function isLoopback(h: string): boolean { return h === 'localhost' || LOOPBACK_V6.test(h) || /^127(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(h); }

/** Decoded, validated database name, or an error. "wcim%5Ftest" and "wcim_test" are the same database; double encoding ("%255F") and control characters are refused. */
export function canonicalDbName(pathname: string): { db: string } | { error: string } {
  let d: string;
  try { d = decodeURIComponent(pathname.replace(/^\//, '')); } catch { return { error: 'the database name is not valid percent-encoding' }; }
  if (/%/.test(d)) return { error: 'the database name is encoded more than once' };
  if (/[\u0000-\u001f\u007f\s]/.test(d)) return { error: 'the database name contains whitespace or control characters' };
  if (d === '' || d.includes('/')) return { error: 'DATABASE_URL names no single database' };
  return { db: d };
}

/** host:port/db in canonical form, for comparing two URLs. Returns null when either part is ambiguous. */
export function canonicalTarget(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const h = canonicalHost(u.hostname), d = canonicalDbName(u.pathname);
  if ('error' in h || 'error' in d) return null;
  return `${h.host}:${u.port || '5432'}/${d.db}`;
}

/** The exact string a person must put in OLORA_ALLOW_REMOTE_TEST_DB to confirm one specific remote test database. */
export function confirmationFor(host: string, port: string, db: string): string { return `${host}:${port}/${db}`; }

export function checkDatabaseUrl(raw: string | undefined, env: Record<string, string | undefined> = {}): GuardVerdict {
  const no = (reason: string): GuardVerdict => ({ ok: false, reason });
  if (raw === undefined || raw.trim() === '') return no('DATABASE_URL is empty, so the target cannot be verified');
  if (raw !== raw.trim() || /[\s\u0000-\u001f]/.test(raw)) return no('DATABASE_URL contains whitespace or control characters');
  if (!/^postgres(ql)?:\/\//i.test(raw)) return no('DATABASE_URL is not a postgres:// or postgresql:// URL');
  let u: URL;
  try { u = new URL(raw); } catch { return no('DATABASE_URL could not be parsed as a URL'); }
  const ch = canonicalHost(u.hostname); if ('error' in ch) return no(ch.error);
  const host = ch.host;
  const port = u.port || '5432';
  if (!/^\d{1,5}$/.test(port)) return no('the port is not a number');
  if (/,/.test(raw.split('@').pop()!.split('/')[0]!)) return no('a multi-host URL cannot be verified');
  const cd = canonicalDbName(u.pathname); if ('error' in cd) return no(cd.error);
  const db = cd.db;
  for (const p of u.searchParams.keys()) {
    if (REDIRECTING_PARAMS.includes(p.toLowerCase())) return no(`the URL parameter "${p}" can redirect the connection away from the host shown`);
  }
  for (const name of PROTECTED_ENV) {
    const other = env[name];
    if (other && other.trim() !== '' && sameTarget(other, raw)) return no(`the target is identical to ${name}, which holds a real database`);
  }
  if (PRODUCTION_HOST_PATTERNS.some((re) => re.test(host))) return no(`host "${host}" belongs to a production or managed database provider`);
  if (PRODUCTION_WORD.test(host) || PRODUCTION_WORD.test(db)) return no('the host or database name looks like production');
  if (!DISPOSABLE_TOKEN.test(db)) return no(`database "${db}" is not unmistakably disposable (its name must contain a whole word such as test, ci, tmp, throwaway, scratch or e2e)`);
  const target = `${host}:${port}/${db}`;
  if (isLoopback(host)) return { ok: true, kind: 'local', target };
  // Remote and disposable-looking: allowed only with an exact, per-database confirmation. "1" or "yes" is not a confirmation.
  const want = confirmationFor(host, port, db);
  if (env.OLORA_ALLOW_REMOTE_TEST_DB === undefined || env.OLORA_ALLOW_REMOTE_TEST_DB === '') {
    return no(`remote test database ${target}: set OLORA_ALLOW_REMOTE_TEST_DB=${want} to confirm this exact database is disposable`);
  }
  if (env.OLORA_ALLOW_REMOTE_TEST_DB !== want) return no(`OLORA_ALLOW_REMOTE_TEST_DB does not match the target exactly (expected ${want})`);
  return { ok: true, kind: 'remote-confirmed', target };
}

function sameTarget(a: string, b: string): boolean {
  const x = canonicalTarget(a), y = canonicalTarget(b);
  if (x !== null && y !== null) return x === y;
  return a === b || a.trim() === b.trim(); // an unparsable protected value can only be matched literally
}

// CLI entry. Process-level code is kept out of the exported function so the unit tests can call checkDatabaseUrl directly.
const isMain = typeof process !== 'undefined' && typeof process.argv[1] === 'string' && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const v = checkDatabaseUrl(process.env.DATABASE_URL, process.env);
  if (v.ok) { console.log(`DB SAFETY GUARD: OK (${v.kind}) ${v.target}`); process.exit(0); }
  console.error(`DB SAFETY GUARD: REFUSED - ${v.reason}`);
  console.error('Nothing was executed. This harness drops and recreates schema objects, so it only runs against a database that is verifiably disposable.');
  process.exit(4);
}
