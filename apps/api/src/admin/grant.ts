// Who is an administrator: the addresses in ADMIN_EMAILS, and only once Google has vouched for that mailbox.
// An email-and-password account with the same address is never promoted, because Olora has not verified who owns it.
// Taking an address out of ADMIN_EMAILS does not remove a role already given: use scripts/grant-role.mjs revoke.
import type { PgQueryable } from '../graph/pgStore.ts';

const EMAIL = /^[^\s@,]{1,64}@[^\s@,]{1,255}\.[^\s@,]{2,}$/;
/** Throws on a malformed entry, so a typing mistake is seen at start-up rather than silently granting nothing. */
export function parseAdminEmails(raw: string | undefined): string[] {
  const list = (raw ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (list.some((x) => !EMAIL.test(x))) throw new Error('ADMIN_EMAILS must be email addresses separated by commas');
  return [...new Set(list)];
}

/** Grants `admin` to listed accounts that have a Google identity. `userId` limits it to the account signing in. Returns how many were new. */
export async function grantListedAdmins(db: PgQueryable, emails: readonly string[], userId: string | null = null): Promise<number> {
  if (emails.length === 0) return 0;
  const { rows } = await db.query(
    `WITH added AS (
       INSERT INTO staff_roles (user_id, role)
       SELECT u.id, 'admin' FROM users u
        WHERE u.email = ANY($1::text[]) AND u.account_status = 'active' AND ($2::uuid IS NULL OR u.id = $2::uuid)
          AND EXISTS (SELECT 1 FROM oauth_identities o WHERE o.user_id = u.id)
          AND NOT EXISTS (SELECT 1 FROM user_credentials c WHERE c.user_id = u.id)
       ON CONFLICT DO NOTHING RETURNING user_id)
     INSERT INTO trust_audit_events (event_type, actor_id, subject_type, subject_id, metadata)
     SELECT 'staff_role_granted', NULL, 'user', user_id, '{"role":"admin","by":"admin_emails"}'::jsonb FROM added RETURNING subject_id`, [[...emails], userId]);
  return rows.length;
}
