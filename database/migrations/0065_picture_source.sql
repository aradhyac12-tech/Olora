-- 0065: where a document picture came from, as the server saw it arrive. Existing pictures stay as they are: NULL means "not recorded". Goes away with the picture itself.
ALTER TABLE case_files ADD COLUMN source text CONSTRAINT case_files_source_check CHECK (source IS NULL OR (source IN ('camera_capture','gallery_import') AND kind IN ('document','document_back')));
ALTER TABLE case_files ADD COLUMN facts jsonb NOT NULL DEFAULT '{}'::jsonb CONSTRAINT case_files_facts_check CHECK (jsonb_typeof(facts) = 'object' AND length(facts::text) <= 1000); -- kind of file, size, SHA-256 of the picture, coded results. Never text that was read
ALTER TABLE case_files ADD COLUMN received_at timestamptz;
