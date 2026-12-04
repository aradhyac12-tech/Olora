# Database setup

Migrations (apply in order with `psql -v ON_ERROR_STOP=1 -f`): `0001_graph_core`, `0002_introductions`, `0003_auth`, `0004_oauth_identities`, **`0006_relationship_lifecycle`** (Slice 4; 0005 is Supabase-only RLS). Each has a `.down.sql`; rollback runs in reverse (0006 first) and is tested, including re-apply.

0006 adds: `invitations`, `invitation_redemptions`, `reports`, `relationship_audit_events` (append-only), `mutation_idempotency`; columns on `relationships` (ended_reason, ended_by, initiated_by, confirm_by, invitation_id) and `relationship_confirmations.allows_traversal`; the `wcim_trusted_relationships` view; guard triggers; block triggers (advisory pair lock + end live relationships); `users_avatar_https` check (NOT VALID, so existing rows are not rejected).

Supabase: after the migrations run `database/supabase/0007_enable_rls_slice4.sql` (RLS on, no policies, for the 5 new tables; same pattern as 0005). The API connects as the table owner and bypasses RLS.

Local/CI: `npm run db:up`, `npm run test:db` (apply, constraint tests, rollback, re-apply), `npm run test:pgstore` (resets schema, applies 0001-0004+0006, runs all PostgreSQL integration tests), `npm run test:e2e` (browser).

Locking contract (never reorder): 1) pair advisory locks `wcim_pair_lock_key(a,b)` in sorted order (blocks: exclusive via trigger; path users: shared), 2) `users` rows FOR SHARE in id order, 3) relationship rows FOR SHARE in id order (revoke/confirm/permission: FOR UPDATE). READ COMMITTED + explicit locks; `SET LOCAL lock_timeout`; retry on 40001/40P01.


0008 adds `users.username`, legacy external-identity proof columns, `instagram_oauth_states`, `relationships.request_note`, and drops the invitation tables (down migration recreates them empty).
0010 adds `users.show_trust_count` (default false), extends the consent-type constraint for `public_trust_count`, and deletes legacy Instagram proof rows from user profiles. Apply it after 0008 and the Supabase RLS migrations. The OAuth schema remains only for safe upgrade compatibility; the current application no longer enables Instagram OAuth.

## 0011 Trust & Identity Center and growth (Slice 5.3)

Order on an existing database that already has 0010:

1. Take a backup.
2. Run `database/migrations/0011_trust_network.sql` **once** (it is not idempotent) with `psql -v ON_ERROR_STOP=1 -f`, or paste the whole file into the Supabase SQL editor. The file is a single transaction.
3. Supabase: run `database/supabase/0012_enable_rls_slice53.sql` (safe to re-run).
4. Deploy the API, then the web app. The new API needs the new tables; the previous API keeps working against the migrated schema only for the features it already had, so keep the gap short.

0011 adds staff roles, contact/identity/affiliation verification, institutions, communities, moderation actions, restrictions and appeals, off-network requests, invitation links, outcomes, daily metrics, shared rate-limit buckets and new `users` columns (all new visibility options default to off). It replaces `wcim_trusted_relationships` so that suspended accounts stop counting.

0012 turns row-level security on with no policies for every table, makes the trusted-relationship view `security_invoker`, and revokes `anon`/`authenticated` access. **Apply it to any existing Supabase project:** before it, the view runs with its owner's rights and can expose relationship rows through the Data API despite table RLS. `security_invoker` needs PostgreSQL 15 or later. The older `0007_enable_rls_slice4.sql` names tables that 0008 removed, so it fails part-way on a fresh setup; 0012 re-asserts RLS on the earlier tables.

Rollback (`0011_trust_network.down.sql`) **destroys** all data in the new tables. Tested locally only.

## 0013 Photo uploads

Run `database/migrations/0013_avatar_uploads.sql` **once** (after 0011), then on Supabase `database/supabase/0014_enable_rls_avatars.sql`, both before deploying the new API. It adds `user_avatars` (one JPEG of at most 100 KB per person) and lets `users.avatar_url` hold the API's own `/v1/avatars/<random key>` path. Picture links saved earlier stay until their owner replaces or removes them. The down migration **deletes every uploaded photo**. Tested locally only.

`npm run test:db` and `npm run test:pgstore` apply 0001-0004, 0006, 0008, 0010, 0011, 0013 and 0015.

## 0015 Terms acceptance and notifications
Run `database/migrations/0015_policy_and_inbox.sql` **once** (after 0013), then on Supabase `database/supabase/0016_enable_rls_policy.sql`, both before deploying the new API.

## Migrations 0021, 0022 and 0023
- `0021_people_finding` (opt-in contact matching and nearby: `people_finding`, `nearby_presence`) and `0022_engagement` (`introduction_requests.purpose`, `profile_discovery`). `0023_notification_prefs` adds `notification_prefs` and optional columns on `profile_discovery`. All are additive; roll back in reverse order with their `.down.sql` files (this drops the tables/column and the data in them, so take a backup first). `npm run test:db` applies, rolls back and re-applies them.
