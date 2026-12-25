// Grant, remove or list staff roles. Run by an operator with database access: this is how the first administrator is made. After that, an administrator chooses admins and reviewers in the app (Admin, Members, a person, Access).
//   DATABASE_URL=... node scripts/grant-role.mjs grant  <email> <admin|moderator|identity_reviewer|analyst|verification_reviewer>
//   DATABASE_URL=... node scripts/grant-role.mjs revoke <email> <role>
//   DATABASE_URL=... node scripts/grant-role.mjs list
import pg from 'pg';
import { DB_SSL_MODES, poolOptions } from '../apps/api/src/server/dbConfig.ts';

const ROLES = ['admin', 'moderator', 'identity_reviewer', 'analyst', 'verification_reviewer'];
const [command, email, role] = process.argv.slice(2);
const usage = () => { console.error(`usage: grant-role.mjs grant|revoke <email> <${ROLES.join('|')}>\n       grant-role.mjs list`); process.exit(2); };
if (!['grant', 'revoke', 'list'].includes(command)) usage();
if (command !== 'list' && (!email || !ROLES.includes(role))) usage();
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required'); process.exit(2); }

// Same TLS behaviour as the API, including DATABASE_SSL (see apps/api/src/server/dbConfig.ts).
const mode = (process.env.DATABASE_SSL || 'auto').trim().toLowerCase();
if (!DB_SSL_MODES.includes(mode)) { console.error('DATABASE_SSL must be one of ' + DB_SSL_MODES.join(', ')); process.exit(2); }
const { connectionString, ssl } = poolOptions(process.env.DATABASE_URL, mode);
const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, ...(ssl === undefined ? {} : { ssl }) });
await client.connect();
try {
  if (command === 'list') {
    const { rows } = await client.query(`SELECT u.email, s.role, s.granted_at FROM staff_roles s JOIN users u ON u.id = s.user_id ORDER BY u.email, s.role`);
    for (const r of rows) console.log(`${r.email}\t${r.role}\t${r.granted_at.toISOString()}`);
    if (!rows.length) console.log('no staff roles granted');
  } else {
    await client.query('BEGIN');
    const user = (await client.query(`SELECT id FROM users WHERE email = lower($1) AND account_status = 'active'`, [email])).rows[0];
    if (!user) { await client.query('ROLLBACK'); console.error('no active account with that email'); process.exitCode = 1; }
    else {
      const r = command === 'grant'
        ? await client.query(`INSERT INTO staff_roles (user_id, role) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [user.id, role])
        : await client.query(`DELETE FROM staff_roles WHERE user_id = $1 AND role = $2`, [user.id, role]);
      if (r.rowCount) await client.query(`INSERT INTO trust_audit_events (event_type, actor_id, subject_type, subject_id, metadata) VALUES ($1, NULL, 'user', $2, $3)`,
        [command === 'grant' ? 'staff_role_granted' : 'staff_role_revoked', user.id, { role }]);
      await client.query('COMMIT');
      console.log(r.rowCount ? `${command}: ${role} — done` : 'nothing to change');
    }
  }
} finally { await client.end(); }
