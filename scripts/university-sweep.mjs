// Operator job: expire overdue university verifications, destroy evidence past its retention date, count reviews stuck for 7+ days.
// Run daily:  DATABASE_URL=... EVIDENCE_ENCRYPTION_KEY=... node scripts/university-sweep.mjs
import pg from 'pg';
import { DB_SSL_MODES, poolOptions } from '../apps/api/src/server/dbConfig.ts';
import { UniversityService } from '../apps/api/src/university/service.ts';
import { jsonLogger } from '../apps/api/src/introductions/logger.ts';
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required'); process.exit(2); }
const mode = (process.env.DATABASE_SSL || 'auto').trim().toLowerCase();
if (!DB_SSL_MODES.includes(mode)) { console.error('DATABASE_SSL must be one of ' + DB_SSL_MODES.join(', ')); process.exit(2); }
const { connectionString, ssl } = poolOptions(process.env.DATABASE_URL, mode);
const pool = new pg.Pool({ connectionString, max: 2, ...(ssl === undefined ? {} : { ssl }) });
try {
  const r = await new UniversityService(pool, { evidenceKey: null, logger: jsonLogger() }).sweep();
  console.log(r.ok ? JSON.stringify(r.value) : 'sweep failed: ' + r.code); process.exitCode = r.ok ? 0 : 1;
} finally { await pool.end(); }
