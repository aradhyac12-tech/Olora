# Turning on MyEDU verification (what the server needs)

The app shows "MyEDU verification is not available yet" until the server can store and scan evidence safely. OLOra never logs in to MyEDU for the member (no password, no API); the member signs in on MyEDU themselves, downloads the official certificate and uploads it here, and a reviewer decides (see `MYEDU_VERIFICATION.md`).

Set these on the API service (Render dashboard > olora-api > Environment). Never paste the values in chat or commit them.

1. `EVIDENCE_ENCRYPTION_KEY`: a 32-byte random key in the format `apps/api/src/trust/config.ts` accepts (generate with `openssl rand -base64 32`). Keep a copy in your password manager: losing it makes stored evidence unreadable.
2. `EVIDENCE_SCANNER=clamd`, `CLAMD_HOST`, `CLAMD_PORT`: a reachable ClamAV daemon. Without a real scanner uploads are quarantined and never cleared (by design).
3. Apply migrations 0044 to 0046 to the database first (staging before production).
4. Seed the regional university list: `psql "$DATABASE_URL" -f database/seeds/universities_regional.sql` (idempotent).
5. Give at least one staff member the `verification_reviewer` role so uploads get reviewed.

Check afterwards: sign in, Profile > Verification > Education, press Verify through MyEDU. NOT verified from this sandbox (no server access).


## Evidence checking at $0 (2026-12-15, replaces the ClamAV plan)
`render.yaml` sets `EVIDENCE_SCANNER=validate` and generates `EVIDENCE_ENCRYPTION_KEY` (never delete it). No scanner is hosted. See `docs/UNIVERSITY_EVIDENCE_ZERO_COST.md` for what this does and does not protect against. `scripts/check-scanner.mjs` only applies if you later choose `clamd`.

## MyEDU address (added 2026-12-15)
Members sign in on https://myedu.oshsu.kg/#/ . The provider row created by migration 0038 still holds the older https://myedu2.oshsu.kg/ . Run `database/seeds/myedu_portal_url.sql` on each database (staging first) to point it at the new address. The app opens either host. Not run against a hosted database from here.
