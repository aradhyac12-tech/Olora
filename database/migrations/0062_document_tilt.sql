-- 0062: up to three pictures of the document while it is tilted (deleted with the case like every other picture), and cancelled passport signing certificates.
ALTER TABLE case_files DROP CONSTRAINT case_files_kind_check;
ALTER TABLE case_files ADD CONSTRAINT case_files_kind_check CHECK (kind IN ('document','document_back','selfie','selfie_2','selfie_3','tilt_1','tilt_2','tilt_3'));

-- One list per country signing key (SHA-256 of its public key). Public data, loaded by an administrator, signature checked before saving.
CREATE TABLE chip_crl (
  key_sha256 text PRIMARY KEY CHECK (key_sha256 ~ '^[0-9a-f]{64}$'), country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  issued_at timestamptz NOT NULL, next_at timestamptz, loaded_by uuid REFERENCES users(id) ON DELETE SET NULL, loaded_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE chip_revoked (key_sha256 text NOT NULL REFERENCES chip_crl(key_sha256) ON DELETE CASCADE, serial text NOT NULL CHECK (serial ~ '^[0-9A-F]{1,60}$'), PRIMARY KEY (key_sha256, serial));
ALTER TABLE chip_crl ENABLE ROW LEVEL SECURITY; ALTER TABLE chip_revoked ENABLE ROW LEVEL SECURITY; -- no policy: only the API's own role reads them
