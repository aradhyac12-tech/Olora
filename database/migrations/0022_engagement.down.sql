BEGIN;
DROP TABLE IF EXISTS profile_discovery;
ALTER TABLE introduction_requests DROP COLUMN IF EXISTS purpose;
COMMIT;
