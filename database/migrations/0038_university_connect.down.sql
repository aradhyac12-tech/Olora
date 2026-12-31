BEGIN;
DROP TABLE IF EXISTS evidence_access_log, verification_appeals, verification_reviews, affiliation_evidence, verification_sessions, occupation_records, education_records, verification_providers,
  institution_programmes, institution_departments, institution_faculties, institution_campuses, institution_aliases CASCADE;
DROP FUNCTION IF EXISTS wcim_seed_oshsu(); DROP FUNCTION IF EXISTS wcim_evidence_transition(); DROP FUNCTION IF EXISTS wcim_no_delete();
DELETE FROM institutions WHERE lower(btrim(name)) = 'osh state university' AND provenance = 'unconfirmed' AND NOT EXISTS (SELECT 1 FROM affiliations a WHERE a.institution_id = institutions.id);
ALTER TABLE institutions DROP COLUMN IF EXISTS name_local, DROP COLUMN IF EXISTS name_en, DROP COLUMN IF EXISTS name_ru, DROP COLUMN IF EXISTS country, DROP COLUMN IF EXISTS city, DROP COLUMN IF EXISTS website,
  DROP COLUMN IF EXISTS external_ids, DROP COLUMN IF EXISTS provenance, DROP COLUMN IF EXISTS provenance_note, DROP COLUMN IF EXISTS last_verified_at, DROP COLUMN IF EXISTS active;
DELETE FROM staff_roles WHERE role = 'verification_reviewer';
ALTER TABLE staff_roles DROP COLUMN IF EXISTS suspended_at;
ALTER TABLE staff_roles DROP CONSTRAINT IF EXISTS staff_roles_role_check;
ALTER TABLE staff_roles ADD CONSTRAINT staff_roles_role_check CHECK (role IN ('admin','moderator','identity_reviewer','analyst'));
COMMIT;
