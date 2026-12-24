-- 0061: passport chips. Country signing certificates from an official master list, loaded by an administrator. Public certificates only: no member data here.
-- What a chip contains is never stored: a case keeps only coded results in review_cases.report.
CREATE TABLE chip_trust_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), signed_by text NOT NULL CHECK (signed_by ~ '^[A-Z]{2}$'), signer_sha256 text NOT NULL CHECK (signer_sha256 ~ '^[0-9a-f]{64}$'),
  certificates int NOT NULL CHECK (certificates > 0), loaded_by uuid REFERENCES users(id) ON DELETE SET NULL, loaded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE chip_trust (
  sha256 text PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'), list_id uuid NOT NULL REFERENCES chip_trust_lists(id) ON DELETE CASCADE,
  country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'), der bytea NOT NULL CHECK (octet_length(der) BETWEEN 100 AND 20000), valid_until timestamptz NOT NULL
);
CREATE INDEX chip_trust_country_idx ON chip_trust (country);
ALTER TABLE chip_trust_lists ENABLE ROW LEVEL SECURITY; ALTER TABLE chip_trust ENABLE ROW LEVEL SECURITY; -- no policy: only the API's own role reads them

ALTER TABLE integrity_signals DROP CONSTRAINT integrity_signals_kind_check;
ALTER TABLE integrity_signals ADD CONSTRAINT integrity_signals_kind_check CHECK (kind IN ('same_photo_file','similar_photo','document_on_other_account','repeated_failures','replayed_picture','photo_changed_after_check','virtual_camera','chip_changed'));
