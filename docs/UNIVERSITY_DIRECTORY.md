# University directory and profile universities

**Principle.** A person adds their university because it describes who they are and helps them find people. OLOra does not prove that they study there. There is no badge, no pending state, no upload, no university email and no approval.

## What was removed

University verification no longer exists: student documents and IDs, certificates, MyEDU attempts, the reviewer queue, institution confirmation, affiliation by institutional email / invite code / administrator, the evidence scan worker and its start-up checks, the statuses and badges, the `/v1/university/*`, `/v1/affiliations*`, `/v1/institutions*` and `/v1/review/affiliations*` routes, the Trust Center "Affiliation" and "Education" parts, the trust-claim types `affiliation` and `education`, the moderator action `remove_affiliation`, and community joining by "confirmed affiliation" (older communities that used it now ask an administrator to approve each request).

Kept: general identity verification, contact verification and unrelated trust and safety. The AES-256-GCM sealing code was moved from `university/evidence.ts` to `trust/sealed.ts` because identity verification uses it (`EVIDENCE_ENCRYPTION_KEY` is still required for that).

**Nothing was dropped from the database.** The old tables (`education_records`, `affiliations`, `evidence`, scan tables and others) stay as dormant data. Drop them later, by hand, after a backup, once you are sure nothing reads them. Old design documents are in `docs/archive/university-verification/`.

## Data model (migration 0054)

`institutions` was extended rather than duplicated: `country_name`, `region`, `category`, `ownership`, `lifecycle` (active/closed/merged), `merged_into`, `name_norm`, `last_synced_at`; with the existing name, local name, aliases (`institution_aliases`), city, https website, `external_ids` and `provenance`. The old unique name index became unique on name **per country**, so identical names in different countries are allowed.

New tables (RLS enabled, no policies: reachable only through the API's server role): `directory_sources` (which source record produced which institution, with licence), `directory_import_runs`, `directory_import_rejects`, `directory_review`, `directory_submissions`, `profile_universities`.

`profile_universities` holds what a person says: institution, optional programme, faculty, department, start and end year, "currently studying", and a visibility switch. Existing `education_records` were copied into it. Verification state was deliberately not copied. Up to five per person.

## API

| Route | Purpose |
|---|---|
| `GET /v1/directory/countries` | countries that have listed institutions |
| `GET /v1/directory/universities?country=XX&q=&after=&limit=` | search inside one country, accent-insensitive, aliases and native scripts, stable cursor paging, local PostgreSQL only |
| `POST /v1/directory/submissions` | name, country, official https website of a missing institution; at most 5 open per person |
| `GET /v1/admin/directory/submissions`, `POST .../:id/decision` | administrator review; an approved entry is stored with provenance `unconfirmed` |
| `GET/POST /v1/me/universities`, `PUT/DELETE /v1/me/universities/:id` | your own list |
| `POST /v1/discovery/search` with `universityId` | optional filter; returns only people who chose to show that university |

A submission never becomes an official record by itself. Search never calls another website.

## Discovery

The same-university signal adds 25 points, below every name, community, route and mutual-connection signal, and only for universities the other person chose to show. It never decides who is shown. A profile shows "Name, Country" only once the two people are connected, and only for universities the owner left visible.

## Importing data

```
DATABASE_URL=... node scripts/directory-import.mjs --source ror  --file ror-v2.json
DATABASE_URL=... node scripts/directory-import.mjs --source hipo --file world_universities_and_domains.json --licence "<what you confirmed>"
```

Behaviour: idempotent (a second run reports everything as unchanged); match order is same source record, same external id, same normalised name in the same country, same website host in the same country, alias; a similar-but-different name in the same country (trigram similarity of 0.85 or more) goes to `directory_review` and is **not** guessed; later sources only fill empty fields and never overwrite; differing names become aliases; refused rows (no name, bad country code, ordinary schools and coaching centres, names that do not indicate higher education) are kept in `directory_import_rejects` with the reason; every run is logged in `directory_import_runs`.

## Data sources and licences (what was actually established)

| Source | Licence | Status here |
|---|---|---|
| ROR (ror.org) data dump | CC0 1.0 | Parser written from the published v2 schema. **Not run against a real dump**: the dump host (Zenodo) was not reachable from the build environment. ROR holds organisations, not accreditation: presence is not recognition. Only organisations typed "education" are read. |
| Hipo "university-domains-list" | **Not stated** in the repository files that could be read | Parser works (10,278 records, 200 countries were parsed to test it). **Not bundled and not redistributed.** The importer refuses to run without `--licence` naming what you confirmed. Check the owner's terms yourself first. |
| WHED (IAU) | Commercial / restricted | Not used. Needs a licence from IAU/UNESCO. |
| National ministry and accreditation registers, UNESCO | Differs per country | Not used. These are the right authoritative sources and each needs its own licence check and a small adapter. |

## Coverage: honest statement

**This delivery ships zero institutions.** No dataset was committed, because the only one that could be downloaded has no licence this project could confirm, and the CC0 one could not be fetched. After you run the importer on data you are entitled to use, the directory contains exactly what that file contains. It will not be complete: ROR does not cover every institution, and ministry registers are the proper route for completeness. Until data is loaded the "Add a university" panel says the list has not been loaded, and people can still request a missing university.

## Deployment

1. Back up the database, then apply `0049` to `0054` in order (and `database/supabase/0028_enable_rls_tap_idv.sql` on Supabase). 0054 only adds objects and copies data; its down script removes only what it added.
2. Deploy the API and web. Old app builds that call `/v1/university/*` will receive 404.
3. Run the importer as above, from an operator machine or a one-off job, with the database URL.
4. Review `directory_review` and `directory_import_rejects` after each run.
5. Optional later clean-up (after backup, by hand): drop the dormant verification tables.
