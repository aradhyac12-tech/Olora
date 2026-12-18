#!/usr/bin/env bash
# Discovery benchmark on disposable local PostgreSQL data. Same guard as the other PG tests (run-pgstore-tests.sh refuses non-local databases). Results: docs/benchmarks/.
# Usage: BENCH_SIZES=100,320,1000,5000 DATABASE_URL=postgres://... bash database/run-discovery-bench.sh
set -euo pipefail
cd "$(dirname "$0")/.."
PG_ONLY=apps/api/tests/bench/discovery.bench.ts bash database/run-pgstore-tests.sh
