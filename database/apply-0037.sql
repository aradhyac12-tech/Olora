-- Live apply for 0037 (whole-token search text normaliser). Safe to run twice. Needs a UTF8 database.
CREATE OR REPLACE FUNCTION wcim_norm_text(t text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ' ' || btrim(regexp_replace(regexp_replace(
           translate(lower(normalize(coalesce(t, ''), NFKC)), E',;:!?()[]{}"''/\\|<>=*@^~`&$%_-\u00a0\u2013\u2014\u2018\u2019\u201c\u201d\u2026', repeat(' ', 37)),
           '\.+(\s|$)', ' ', 'g'), '\s+', ' ', 'g')) || ' '
$$;
