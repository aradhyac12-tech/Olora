-- Evidence download grants become single-use and stored (hash only). A grant is consumed by one atomic UPDATE, so two concurrent downloads cannot both succeed.
CREATE TABLE IF NOT EXISTS evidence_download_grants (
  grant_hash  bytea PRIMARY KEY CHECK (length(grant_hash) = 32),
  evidence_id uuid NOT NULL REFERENCES affiliation_evidence(id) ON DELETE CASCADE,
  actor_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT grant_short_lived CHECK (expires_at <= created_at + interval '5 minutes'));
CREATE INDEX IF NOT EXISTS evidence_download_grants_exp ON evidence_download_grants (expires_at);
