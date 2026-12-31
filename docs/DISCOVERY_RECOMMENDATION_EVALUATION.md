# Discovery ranking evaluation (narrow, honest)

Scope: only the pure name-search ranker (`apps/api/src/discovery/ranking.ts`). It is NOT an evaluation of the full recommendation / people-you-may-know engine, and NOT of real users.

Test: `apps/api/tests/rankingEvaluation.test.ts` (seeded generator, 400 synthetic people, query "aida"; relevant = name matches the query).
Executed locally 2026-12-07; it asserts: same seed → identical order; no duplicates; precision@5, @10, @20 each ≥ 0.99 (measured values are asserted, not just printed); every explanation sentence is present exactly when its signal is true (affiliation, mutual, introduction route).

Not done: diversity measures, eligibility-violation counts over the SQL recommenders, explanation checks on the full engine, a bounded-size run at 1k–100k. No scale or quality claim beyond this test is made.
