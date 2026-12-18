-- App releases: each Android app file (APK) an administrator uploaded, so installed apps can be told a newer one exists.
-- The file itself lives in storage; this row records which version it is and where it is.
CREATE TABLE app_releases (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  build      integer NOT NULL CHECK (build BETWEEN 1 AND 2000000000),
  version    text NOT NULL CHECK (version ~ '^[0-9]+(\.[0-9]+){0,3}([-+][0-9A-Za-z.-]{1,20})?$' AND length(version) <= 30),
  url        text NOT NULL CHECK (url ~ '^https://[^[:space:]]+$' AND length(url) <= 600),
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 500000000),
  notes      text NOT NULL DEFAULT '' CHECK (length(notes) <= 400),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_releases_build_unique UNIQUE (build)
);
