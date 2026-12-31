import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkDatabaseUrl, confirmationFor } from '../../../database/db-safety-guard.ts';

const ROOT = resolve(import.meta.dirname, '../../..');
const refused = (url: string | undefined, env: Record<string, string | undefined> = {}) => { const v = checkDatabaseUrl(url, env); assert.equal(v.ok, false, `expected refusal for ${url}`); return (v as { reason: string }).reason; };
const allowed = (url: string, env: Record<string, string | undefined> = {}) => { const v = checkDatabaseUrl(url, env); assert.equal(v.ok, true, `expected allow for ${url}: ${v.ok ? '' : v.reason}`); return v as { ok: true; kind: string; target: string }; };

test('guard: the default local test database is allowed', () => {
  assert.equal(allowed('postgres://wcim_test:wcim_test_password@localhost:55432/wcim_test').kind, 'local');
  assert.equal(allowed('postgresql://u:p@127.0.0.1:5432/olora_e2e').kind, 'local');
  assert.equal(allowed('postgres://u:p@[::1]:5432/scratch_db').kind, 'local');
});
test('guard: the CI PostgreSQL service (localhost:55432/wcim_test) is allowed', () => {
  assert.equal(allowed('postgres://wcim_test:wcim_test_password@localhost:55432/wcim_test', { CI: 'true', GITHUB_ACTIONS: 'true' }).target, 'localhost:55432/wcim_test');
});
test('guard: a localhost database whose name is not disposable is refused', () => {
  assert.match(refused('postgres://u:p@localhost:5432/postgres'), /not unmistakably disposable/);
  assert.match(refused('postgres://u:p@localhost:5432/olora'), /not unmistakably disposable/);
  assert.match(refused('postgres://u:p@localhost:5432/contest'), /not unmistakably disposable/); // "test" must be a whole token
});
test('guard: a production word in the host or name is refused even when "test" is also present', () => {
  assert.match(refused('postgres://u:p@localhost:5432/olora_prod_test'), /looks like production/);
  assert.match(refused('postgres://u:p@prod-db.internal:5432/app_test'), /looks like production/);
});
test('guard: remote disposable database needs an exact per-database confirmation', () => {
  const url = 'postgres://u:p@ci-db.example.org:5432/olora_ci_tmp';
  assert.match(refused(url), /OLORA_ALLOW_REMOTE_TEST_DB=ci-db\.example\.org:5432\/olora_ci_tmp/);
  assert.match(refused(url, { OLORA_ALLOW_REMOTE_TEST_DB: '1' }), /does not match the target exactly/);
  assert.match(refused(url, { OLORA_ALLOW_REMOTE_TEST_DB: 'yes' }), /does not match/);
  assert.match(refused(url, { OLORA_ALLOW_REMOTE_TEST_DB: 'ci-db.example.org:5432/other_test' }), /does not match/);
  const ok = allowed(url, { OLORA_ALLOW_REMOTE_TEST_DB: confirmationFor('ci-db.example.org', '5432', 'olora_ci_tmp') });
  assert.equal(ok.kind, 'remote-confirmed');
});
test('guard: remote database with a non-disposable name is refused even with a confirmation', () => {
  assert.match(refused('postgres://u:p@db.example.org:5432/app', { OLORA_ALLOW_REMOTE_TEST_DB: 'db.example.org:5432/app' }), /not unmistakably disposable/);
});
test('guard: Supabase production is refused in every form, confirmation or not', () => {
  const env = { OLORA_ALLOW_REMOTE_TEST_DB: 'db.abcdefghijklmnop.supabase.co:5432/postgres' };
  assert.match(refused('postgresql://postgres:secret@db.abcdefghijklmnop.supabase.co:5432/postgres', env), /production or managed database provider/);
  assert.match(refused('postgresql://postgres.abcdefghijklmnop:secret@aws-0-ap-south-1.pooler.supabase.com:6543/postgres'), /production or managed database provider/);
  // even a database named like a test one on a Supabase host is refused
  assert.match(refused('postgresql://postgres:secret@db.abcdefghijklmnop.supabase.co:5432/olora_test', { OLORA_ALLOW_REMOTE_TEST_DB: 'db.abcdefghijklmnop.supabase.co:5432/olora_test' }), /production or managed database provider/);
});
test('guard: other managed hosts are refused', () => {
  for (const h of ['x.abc.us-east-1.rds.amazonaws.com', 'ep-cool-123.neon.tech', 'dpg-abc.oregon-postgres.render.com', 'api.heyolora.com'])
    assert.match(refused(`postgres://u:p@${h}:5432/app_test`, { OLORA_ALLOW_REMOTE_TEST_DB: `${h}:5432/app_test` }), /production or managed database provider/);
});
test('guard: a target equal to a protected production variable is refused', () => {
  const u = 'postgres://u:p@localhost:5432/wcim_test';
  assert.match(refused(u, { SUPABASE_DB_URL: u }), /identical to SUPABASE_DB_URL/);
  assert.match(refused(u, { PRODUCTION_DATABASE_URL: 'postgres://other:pw@localhost:5432/wcim_test' }), /identical to PRODUCTION_DATABASE_URL/);
});
test('guard: invalid or unverifiable URLs are refused', () => {
  assert.match(refused(undefined), /empty/);
  assert.match(refused(''), /empty/);
  assert.match(refused('   '), /empty/);
  assert.match(refused('not a url'), /whitespace or control/);
  assert.match(refused('notaurl'), /not a postgres/);
  assert.match(refused('http://localhost:5432/wcim_test'), /not a postgres/);
  assert.match(refused('postgres://'), /could not be parsed|no host/);
  assert.match(refused('postgres://u:p@localhost:5432/'), /no single database/);
  assert.match(refused('postgres://u:p@localhost:5432'), /no single database/);
  assert.match(refused('postgres://u:p@localhost:99999999/wcim_test'), /could not be parsed/);
  assert.match(refused('postgres://u:p@localhost:5432/wcim_test\n'), /whitespace or control/);
  assert.match(refused('postgres://u:p@a.example.org,b.example.org:5432/wcim_test'), /multi-host|could not be parsed|not unmistakably|OLORA_ALLOW/);
});
test('guard: URL parameters that redirect the connection are refused', () => {
  assert.match(refused('postgres://u:p@localhost:5432/wcim_test?host=db.abcdefgh.supabase.co'), /can redirect the connection/);
  assert.match(refused('postgres://u:p@localhost:5432/wcim_test?dbname=postgres'), /can redirect the connection/);
  assert.match(refused('postgres://u:p@localhost:5432/wcim_test?service=prod'), /can redirect the connection/);
  assert.equal(allowed('postgres://u:p@localhost:5432/wcim_test?sslmode=disable').kind, 'local');
});
test('guard: a refusal never contains the password', () => {
  const r = refused('postgresql://postgres:Sup3rSecretPw@db.abcdefghijklmnop.supabase.co:5432/postgres');
  assert.ok(!r.includes('Sup3rSecretPw'));
});

// --- Harness level: each destructive script must refuse BEFORE running any SQL. A fake psql records every call. ---
function harness(script: string, url: string, extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'));
  const log = join(dir, 'psql-calls.log');
  const fake = join(dir, 'psql');
  writeFileSync(fake, `#!/usr/bin/env bash\necho "$@" >> "${log}"\nexit 1\n`);
  chmodSync(fake, 0o755);
  const r = spawnSync('bash', [join(ROOT, script)], { env: { PATH: `${dir}:${process.env.PATH}`, HOME: process.env.HOME ?? '/tmp', DATABASE_URL: url, ...extra }, encoding: 'utf8', timeout: 30_000 });
  const called = existsSync(log);
  rmSync(dir, { recursive: true, force: true });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, called };
}
const SCRIPTS = ['database/run-pgstore-tests.sh', 'apps/api/tests/e2e/run-e2e.sh', 'database/run-db-tests.sh'];
for (const s of SCRIPTS) {
  test(`harness ${s}: Supabase production URL is refused (exit 4) and no SQL is executed`, () => {
    const r = harness(s, 'postgresql://postgres:Sup3rSecretPw@db.abcdefghijklmnop.supabase.co:5432/postgres');
    assert.equal(r.status, 4); assert.equal(r.called, false, 'psql must not be invoked'); assert.match(r.out, /DB SAFETY GUARD: REFUSED/); assert.ok(!r.out.includes('Sup3rSecretPw'));
  });
  test(`harness ${s}: invalid URL is refused (exit 4) and no SQL is executed`, () => {
    const r = harness(s, 'definitely-not-a-url');
    assert.equal(r.status, 4); assert.equal(r.called, false);
  });
  test(`harness ${s}: unconfirmed remote test database is refused (exit 4) and no SQL is executed`, () => {
    const r = harness(s, 'postgres://u:p@db.example.org:5432/olora_test');
    assert.equal(r.status, 4); assert.equal(r.called, false); assert.match(r.out, /OLORA_ALLOW_REMOTE_TEST_DB/);
  });
  test(`harness ${s}: the default local database passes the guard (the script then reaches psql, which the fake makes unreachable: exit 3 NOT RUN)`, () => {
    const r = harness(s, 'postgres://wcim_test:wcim_test_password@localhost:55432/wcim_test');
    assert.match(r.out, /DB SAFETY GUARD: OK \(local\)/); assert.equal(r.called, true, 'after the guard passes the script reaches psql');
  });
}

// ---- canonicalization regressions (confirmed bypasses A and B, and their relatives) ----
test('guard A: an encoded database name is the same database as the plain name (protected-env comparison)', () => {
  const protectedUrl = 'postgres://user:pw@localhost:5432/wcim_test';
  for (const enc of ['wcim%5Ftest', 'wcim%5ftest', '%77cim_test', 'wcim_t%65st']) {
    assert.match(refused(`postgres://user:pw@localhost:5432/${enc}`, { PRODUCTION_DATABASE_URL: protectedUrl }), /identical to PRODUCTION_DATABASE_URL/, enc);
  }
  // and the other way round: the protected value is the encoded one
  assert.match(refused(protectedUrl, { SUPABASE_DB_URL: 'postgres://user:pw@localhost:5432/wcim%5Ftest' }), /identical to SUPABASE_DB_URL/);
});
test('guard A: double encoding, control characters and malformed escapes are refused, not guessed at', () => {
  assert.match(refused('postgres://u:p@localhost:5432/wcim%255Ftest'), /encoded more than once/);
  assert.match(refused('postgres://u:p@localhost:5432/wcim_test%0A'), /whitespace or control/);
  assert.match(refused('postgres://u:p@localhost:5432/wcim_test%00'), /whitespace or control/);
  assert.match(refused('postgres://u:p@localhost:5432/wcim%ZZtest'), /percent-encoding/);
  assert.match(refused('postgres://u:p@localhost:5432/a%2Fb_test'), /no single database/);
});
test('guard B: a trailing-dot provider host is still a provider host, and a confirmation cannot override it', () => {
  for (const h of ['db.example.supabase.co.', 'DB.Example.Supabase.CO.', 'x.pooler.supabase.com.', 'a.rds.amazonaws.com.', 'x.neon.tech.', 'app.heyolora.com.']) {
    assert.match(refused(`postgres://u:p@${h}:5432/app_test`), /production or managed database provider/, h);
    assert.match(refused(`postgres://u:p@${h}:5432/app_test`, { OLORA_ALLOW_REMOTE_TEST_DB: `${h.toLowerCase()}:5432/app_test` }), /production or managed database provider/, h);
    assert.match(refused(`postgres://u:p@${h}:5432/app_test`, { OLORA_ALLOW_REMOTE_TEST_DB: `${h.toLowerCase().replace(/\.$/, '')}:5432/app_test` }), /production or managed database provider/, h);
  }
  assert.match(refused('postgres://u:p@db.example.supabase.co..:5432/app_test'), /empty DNS label/);
  assert.match(refused('postgres://u:p@.db.example.org:5432/app_test'), /empty DNS label/);
});
test('guard B: a trailing dot or different case does not change a protected-env comparison, and the confirmation string is canonical', () => {
  assert.match(refused('postgres://u:p@Localhost.:5432/wcim_test', { POSTGRES_URL: 'postgres://u:p@localhost:5432/wcim_test' }), /identical to POSTGRES_URL/);
  assert.match(refused('postgres://u:p@LOCALHOST:5432/wcim_test', { DIRECT_URL: 'postgres://u:p@localhost.:5432/wcim_test' }), /identical to DIRECT_URL/);
  const url = 'postgres://u:p@CI-DB.Example.org.:5432/olora_ci_tmp';
  assert.equal(allowed(url, { OLORA_ALLOW_REMOTE_TEST_DB: 'ci-db.example.org:5432/olora_ci_tmp' }).target, 'ci-db.example.org:5432/olora_ci_tmp');
});
test('guard: equivalent loopback spellings are local; ambiguous ones are not silently trusted', () => {
  for (const h of ['localhost', 'LOCALHOST', 'localhost.', '127.0.0.1', '127.1.2.3', '[::1]', '[0:0:0:0:0:0:0:1]']) assert.equal(allowed(`postgres://u:p@${h}:5432/wcim_test`).kind, 'local', h);
  for (const h of ['127.1', '2130706433', '0x7f.0.0.1', '0.0.0.0']) assert.match(refused(`postgres://u:p@${h}:5432/wcim_test`), /remote test database/, h);
});
test('guard: every redirecting URL parameter is refused, in any letter case', () => {
  for (const p of ['host', 'HOST', 'hostaddr', 'dbname', 'service', 'servicefile', 'passfile', 'user', 'target_session_attrs', 'options']) {
    assert.match(refused(`postgres://u:p@localhost:5432/wcim_test?${p}=db.example.supabase.co`), /can redirect the connection/, p);
  }
  assert.match(refused('postgres://u:p@localhost:5432/wcim_test?sslmode=disable&Host=x'), /can redirect the connection/);
});
test('guard: every protected environment variable is compared (host, port and decoded name)', () => {
  for (const name of ['PRODUCTION_DATABASE_URL', 'PROD_DATABASE_URL', 'DATABASE_URL_PRODUCTION', 'SUPABASE_DB_URL', 'DIRECT_URL', 'POSTGRES_URL', 'POSTGRES_URL_NON_POOLING', 'RENDER_DATABASE_URL']) {
    assert.match(refused('postgres://a:b@localhost:5432/wcim_test', { [name]: 'postgresql://other:pw@LOCALHOST.:5432/wcim%5Ftest?sslmode=require' }), new RegExp(`identical to ${name}`), name);
  }
  assert.equal(checkDatabaseUrl('postgres://a:b@localhost:5432/wcim_test', { POSTGRES_URL: 'postgres://a:b@localhost:5433/wcim_test' }).ok, true); // another port is another server
});
test('guard: no refusal message ever contains the password or the username', () => {
  const urls = ['postgres://admin:S3cretPw!@db.example.supabase.co.:5432/app_test', 'postgres://admin:S3cretPw!@localhost:5432/wcim%255Ftest', 'postgres://admin:S3cretPw!@localhost:5432/wcim_test?host=x', 'postgres://admin:S3cretPw!@ci.example.org:5432/app_ci'];
  for (const url of urls) { const r = refused(url); assert.ok(!r.includes('S3cretPw') && !r.includes('admin'), r); }
  const r = refused('postgres://admin:S3cretPw!@localhost:5432/wcim_test', { PRODUCTION_DATABASE_URL: 'postgres://admin:S3cretPw!@localhost:5432/wcim_test' }); assert.ok(!r.includes('S3cretPw'));
});
