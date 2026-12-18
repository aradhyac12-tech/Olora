# Phase 4: discovery privacy
All eligibility goes through `apps/api/src/discovery/eligibility.ts` (`eligibleTarget`, `canConnectThrough`, `wcim_users_blocked`, `wcim_has_restriction`). No discovery rewrite, no offset pagination, four tabs unchanged.

## Parity audit (test: `tests/pg/discovery.parity.phase4.integration.test.ts`, 6 tests, PG-backed)
Five exclusion states (blocked either way, discovery off, suspended, deleted/unlisted, not-findable) are checked across 8 surfaces, plus enumeration equality (the set a viewer can reach by any route equals the set the central rule allows) and concurrent block / discovery-off / suspension racing with reads: no leak once the change is acknowledged.
**Result: PASS. No discovery leak was found.** Not covered by a dedicated parity test (PARTIAL): hidden university affiliation, community membership, recommendation-explanation text, and the intermediary path. Expiry and visibility on affiliations were read in code (`VISIBLE_AFFILIATIONS` requires status verified, not expired, `is_visible`, approved institution) but are not asserted by this suite.

## Permission matrix (what a viewer may see of a target)
| Target state | Search/Explore | Name lookup | Contacts match | Nearby | Intro path |
|---|---|---|---|---|---|
| normal, discoverable | yes | if findable_by_name | if opted in | if opted in + fresh | yes |
| discoverable off | no | no | no | no | no new paths |
| blocked either way | no | no | no | no | no |
| suspended | no | no | no | no | no |
| deleted | no | no | no | no | no |
