> **Historical report (superseded where it names a latest migration).** Migrations are now current through **0043**; the authoritative sequence, the RLS/grant steps for 0040-0043 and the live-state check are in `docs/MIGRATIONS.md`. Never apply `.down.sql` scripts to production.

# Discovery, trust and University Connect: final audit pointer

The full, honest matrix lives in `OLORA_DISCOVERY_INTELLIGENCE_VALIDATION.md`. In short:

**Changed:** people are findable by default with one privacy switch (legacy accounts handled conservatively with a one-time notice); one eligibility rule (`discovery/eligibility.ts`, `wcim_discovery_eligible`) now used by discovery, directory, name search and university search; restricted intermediaries no longer bridge people; university evidence is bound to a verified identity, institution-confirmed needs two reviewers and recorded proof, providers cannot advertise unbuilt signed assertions; the affiliation projection is recomputed from all education records; UI: status-bar overlap, cold-start flicker, blank-on-resume and late-appearing profile cards.

**Migrations:** `0039_discovery_defaults` (up and down, applied/rolled back/re-applied by `test:db`).

**Not done:** ranking evaluation, scenario tests A–H, adversarial contact/nearby tests, benchmarks at scale, CI run, staging run, device tests, OshSU directory data, full education/occupation forms.

**Verdict:** NO-GO for production; conditional GO for staging.
