-- Ordered, paged browsing of everyone who is available (the Connections directory). An index only; no data changes.
CREATE INDEX IF NOT EXISTS users_directory_idx ON users (lower(display_name), id) WHERE discoverable AND account_status = 'active' AND username IS NOT NULL;
