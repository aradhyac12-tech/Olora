# Verified database TLS (NOT YET VERIFIED against a live database)

Today `render.yaml` sets `DATABASE_SSL=no-verify`: traffic is encrypted but the database's certificate is not checked, so an on-path attacker could impersonate it. The code path `DATABASE_SSL=verify` already exists (`apps/api/src/server/dbConfig.ts`).

## Steps (staging first; I could not run any of them: no access to your Supabase project or Render)
1. In the Supabase dashboard (Project Settings → Database → SSL configuration) download the **CA certificate** for the project. It is a public certificate, not a secret. (The pooler and direct host share the project CA; confirm in the dashboard which one applies to your connection string.)
2. Store it outside git, e.g. as a Render *Secret File* at `/etc/secrets/supabase-ca.crt`. Do not commit it.
3. Set `NODE_EXTRA_CA_CERTS=/etc/secrets/supabase-ca.crt` and `DATABASE_SSL=verify` on a **staging** service.
4. Deploy and check: `/healthz` returns ok; sign in; open Connections (a database query); in Supabase, restart the pooler or wait for an idle disconnect and confirm the API reconnects; read the logs for `SELF_SIGNED_CERT_IN_CHAIN`, `UNABLE_TO_VERIFY_LEAF_SIGNATURE` or `CERT_HAS_EXPIRED`: there must be none.
5. Only after all pass: repeat on production, then change `render.yaml` to `verify`.
Do **not** claim verified TLS until step 4 has succeeded on a real connection. A CA that rotates needs the file refreshed before it expires.


## Update: certificate authority support (code done, rollout still yours)
- New optional `DATABASE_CA_CERT` (the database's public CA certificate in PEM; `\n` allowed). Used only with `DATABASE_SSL=verify`. A wrong or missing CA makes the connection fail; the code never falls back to unverified.
- Tested locally against a throwaway TLS Postgres and CA (`apps/api/tests/pg/tls.integration.test.ts`: right CA connects, a different CA is refused, no CA is refused, no-verify still connects). This proves the code path. It does NOT prove Supabase: I could not reach your Supabase project from here.
- `render.yaml` still says `DATABASE_SSL=no-verify`. Switching it blind could take the API down, so I left it. To switch: download the CA certificate from Supabase (Database settings, SSL), set `DATABASE_CA_CERT` and `DATABASE_SSL=verify` on a STAGING service, confirm `/readyz` is ok, then production. Roll back by setting `DATABASE_SSL=no-verify` again.
- Status: TLS verification of the production connection is BLOCKED (owner action). Do not call it verified until staging connects.


## Update 2026-12-09: verification is now the configured default (rollout still yours)
- `render.yaml` sets `DATABASE_SSL=verify` for **olora-api** and **olora-api-staging**. `NODE_ENV=production` refuses to start with anything else unless `ALLOW_UNVERIFIED_DB_TLS=1` (unit-tested). Verification is never disabled to make a connection work: without the right CA the connection fails and `/readyz` reports `reason=tls`.
- Supply the CA by `DATABASE_CA_CERT` (PEM, public) **or** `NODE_EXTRA_CA_CERTS` (file path). Both paths are tested locally against a throwaway CA (`npm run test:pgtls`, 6 tests). No certificate or secret is committed.
- **Deploy order matters:** set the CA variable on the Render service BEFORE the blueprint's `verify` takes effect, otherwise the API cannot reach the database. If that happens, fix the CA; do not switch to `no-verify`.
- The statement above ("render.yaml still says no-verify") is superseded. Still NOT verified against a real Supabase connection: see the staging matrix.
