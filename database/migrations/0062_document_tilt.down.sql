DROP TABLE chip_revoked; DROP TABLE chip_crl;
DELETE FROM case_files WHERE kind IN ('tilt_1','tilt_2','tilt_3');
ALTER TABLE case_files DROP CONSTRAINT case_files_kind_check;
ALTER TABLE case_files ADD CONSTRAINT case_files_kind_check CHECK (kind IN ('document','document_back','selfie','selfie_2','selfie_3'));
