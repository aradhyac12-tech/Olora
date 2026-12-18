-- Every introduction request stores the chance estimate that was true when it was made, so the weights in apps/api/src/strength/model.ts can later be
-- calibrated against what really happened (accepted / declined / expired). Nothing here is shown to anyone; it holds a band and a number, no relationships.
CREATE TABLE IF NOT EXISTS route_estimates (
  request_id uuid PRIMARY KEY REFERENCES introduction_requests(id) ON DELETE CASCADE,
  band       text NOT NULL CHECK (band IN ('good','fair','low')),
  score      numeric(4,2) NOT NULL CHECK (score >= 0 AND score <= 1),
  created_at timestamptz NOT NULL DEFAULT now()
);
