# University directory data

Seed (in `wcim_seed_oshsu()`, run by the migration): Osh State University, Osh, KG, `https://oshsu.kg/`, English and Kyrgyz names, aliases OshSU / ОшГУ / ОшМУ and the Russian full name, provenance **unconfirmed**. **Faculties, departments and programmes are deliberately not seeded**: I did not have a reliable public or institution-issued source here. An administrator adds them (Staff tools → University directory, or `POST /v1/university/admin/directory`) and then marks the institution `public_source` or `institution_issued` and sets `verifiedNow`.

Rules: add only what a public or institution-issued source supports; aliases are unique across the directory after case/space normalisation, and faculties/departments/programmes are unique per parent, so spelling variants cannot create duplicates; every edit is audited.

Add another university: insert it into `institutions` (status `approved`) through the existing admin tool or SQL, add aliases and structure, then add a `verification_providers` row (`provider_kind`, `portal_url`, `instructions`). Use `endorsed_by_institution = true` only if the institution has actually agreed. To switch a university off set `institutions.active = false`.
