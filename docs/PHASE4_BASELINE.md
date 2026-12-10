# Phase 4 baseline (2026-12-09)
Start state: unit 285/285, pgstore 310/310, TLS 6/6, e2e 31/31, typecheck and build clean (see PHASE_1_3_SECURITY_RELEASE_REPORT.md). Latest migration before this phase: 0043.
Known gaps found at the start, all addressed or documented below: university evidence had no malware-scan step (upload was immediately reviewable); `key_version` was stored but rotation was not built; the university retention sweep existed but was never scheduled in `main.ts`; `GET /v1/finding/nearby` had only the generic 240/min read limit.
