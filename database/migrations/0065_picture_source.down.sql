-- Rollback of 0065. Pictures and cases stay; only the note about where a picture came from is lost.
ALTER TABLE case_files DROP COLUMN received_at, DROP COLUMN facts, DROP COLUMN source;
