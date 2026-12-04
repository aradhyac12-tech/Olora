// DATABASE_SSL=verify is real: with the right certificate authority the connection works; with a wrong CA, or none, it FAILS and never falls back to unverified.
// Needs a TLS-enabled Postgres (see TLS_TEST_URL and TLS_TEST_CA_FILE / TLS_TEST_OTHER_CA_FILE); skipped without one. This proves the code path against a throwaway CA, not Supabase's own CA.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { poolOptions } from '../../src/server/dbConfig.ts';

const url = process.env.TLS_TEST_URL, ca = process.env.TLS_TEST_CA_FILE, other = process.env.TLS_TEST_OTHER_CA_FILE;
const skip = !(url && ca && other);
const ping = async (mode: 'verify' | 'no-verify', pem?: string) => { const p = new pg.Pool(poolOptions(url!, mode, pem)); try { return (await p.query('select 1 as ok')).rows[0].ok; } finally { await p.end(); } };

test('verify + the right CA connects', { skip }, async () => { assert.equal(await ping('verify', readFileSync(ca!, 'utf8')), 1); });
test('verify + a different CA is refused', { skip }, async () => { await assert.rejects(ping('verify', readFileSync(other!, 'utf8')), /self.signed|unable to|certificate/i); });
test('verify with no CA is refused (no silent downgrade)', { skip }, async () => { await assert.rejects(ping('verify'), /self.signed|unable to|certificate/i); });
test('no-verify still connects (the documented weaker mode)', { skip }, async () => { assert.equal(await ping('no-verify'), 1); });
