// DATABASE_SSL=verify is real: with the right certificate authority the connection works; with a wrong CA, or none, it FAILS and never falls back to unverified.
// Needs a TLS-enabled Postgres (see TLS_TEST_URL and TLS_TEST_CA_FILE / TLS_TEST_OTHER_CA_FILE); skipped without one. This proves the code path against a throwaway CA, not Supabase's own CA.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { poolOptions } from '../../src/server/dbConfig.ts';

const url = process.env.TLS_TEST_URL, ca = process.env.TLS_TEST_CA_FILE, other = process.env.TLS_TEST_OTHER_CA_FILE;
const skip = !(url && ca && other);
const ping = async (mode: 'verify' | 'no-verify', pem?: string) => { const p = new pg.Pool(poolOptions(url!, mode, pem)); try { return (await p.query('select 1 as ok')).rows[0].ok; } finally { await p.end(); } };

test('verify + the right CA connects', { skip }, async () => { assert.equal(await ping('verify', readFileSync(ca!, 'utf8')), 1); });
test('verify + a different CA is refused', { skip }, async () => { await assert.rejects(ping('verify', readFileSync(other!, 'utf8')), /self.signed|unable to|certificate/i); });
test('verify with no CA is refused (no silent downgrade)', { skip }, async () => { await assert.rejects(ping('verify'), /self.signed|unable to|certificate/i); });
test('no-verify still connects (the documented weaker mode)', { skip }, async () => { assert.equal(await ping('no-verify'), 1); });

// The second way to supply the CA: NODE_EXTRA_CA_CERTS (a file path read by Node at process start, so it needs a fresh process).
const viaEnv = (caFile: string) => spawnSync(process.execPath, ['--input-type=module', '-e', `import pg from 'pg'; import { poolOptions } from './apps/api/src/server/dbConfig.ts'; const p = new pg.Pool(poolOptions(process.env.U, 'verify')); try { console.log((await p.query('select 1 as ok')).rows[0].ok); } catch (e) { console.error(e.message); process.exitCode = 1; } finally { await p.end(); }`], { env: { ...process.env, U: url!, NODE_EXTRA_CA_CERTS: caFile }, encoding: 'utf8' });
test('verify + NODE_EXTRA_CA_CERTS with the right CA connects', { skip }, () => { const r = viaEnv(ca!); assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), '1'); });
test('verify + NODE_EXTRA_CA_CERTS with a different CA is refused', { skip }, () => { const r = viaEnv(other!); assert.notEqual(r.status, 0); assert.match(r.stderr, /self.signed|unable to|certificate/i); });
