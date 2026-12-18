-- Removes the directory tables. Profile selections are copies; the original education_records rows were never changed.
DROP TABLE IF EXISTS profile_universities, directory_submissions, directory_review, directory_import_rejects, directory_import_runs, directory_sources;
DROP INDEX IF EXISTS institutions_name_trgm, institution_aliases_trgm, institution_aliases_prefix_idx, institutions_country_name_idx, institutions_name_country_uq;
CREATE UNIQUE INDEX IF NOT EXISTS institutions_name_uq ON institutions (lower(btrim(name)));
ALTER TABLE institutions DROP COLUMN IF EXISTS country_name, DROP COLUMN IF EXISTS region, DROP COLUMN IF EXISTS category, DROP COLUMN IF EXISTS ownership, DROP COLUMN IF EXISTS lifecycle, DROP COLUMN IF EXISTS merged_into, DROP COLUMN IF EXISTS name_norm, DROP COLUMN IF EXISTS last_synced_at;
