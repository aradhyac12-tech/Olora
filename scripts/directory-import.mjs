// Operator job: import a university list into the local directory. Nothing is fetched here; you pass a file you have already downloaded.
//   DATABASE_URL=... node scripts/directory-import.mjs --source ror --file ror-v2.json
//   DATABASE_URL=... node scripts/directory-import.mjs --source hipo --file world_universities_and_domains.json --licence "<what you confirmed>"
// Safe to repeat: a second run over the same file changes nothing. Uncertain matches go to the review queue; refused rows are kept with a reason.
import fs from 'node:fs';
import pg from 'pg';
import { DB_SSL_MODES, poolOptions } from '../apps/api/src/server/dbConfig.ts';
import { SOURCES } from '../apps/api/src/directory/sources.ts';
import { DirectoryImporter } from '../apps/api/src/directory/import.ts';
const arg = (n) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : undefined; };
const source = arg('source'), file = arg('file'), licence = arg('licence');
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required'); process.exit(2); }
const def = source && SOURCES[source];
if (!def || !file) { console.error(`usage: --source <${Object.keys(SOURCES).join('|')}> --file <path> [--licence "<text>"]`); process.exit(2); }
if (def.licence === 'operator-confirmed' && !licence) { console.error(`${source} has no licence this tool can confirm. Check the owner's terms yourself and pass --licence "<what you confirmed>". Nothing was imported.`); process.exit(2); }
const mode = (process.env.DATABASE_SSL || 'auto').trim().toLowerCase();
if (!DB_SSL_MODES.includes(mode)) { console.error('DATABASE_SSL must be one of ' + DB_SSL_MODES.join(', ')); process.exit(2); }
const { connectionString, ssl } = poolOptions(process.env.DATABASE_URL, mode);
const pool = new pg.Pool({ connectionString, max: 2, ...(ssl === undefined ? {} : { ssl }) });
try {
  const records = def.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  const r = await new DirectoryImporter(pool).run(source, licence || def.licence, records);
  console.log(JSON.stringify(r)); process.exitCode = r.status === 'completed' ? 0 : 1;
} finally { await pool.end(); }
