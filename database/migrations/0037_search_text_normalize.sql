-- 0037_search_text_normalize.sql — whole-token matching for people search (Phase 2G). Replaces "LIKE '%word%'" (which made "art" match "cartography").
-- wcim_norm_text(t) = Unicode NFKC, then lower-case (the same ORDER as apps/api/src/discovery/terms.ts normText); separators become spaces, "." at the end of a word is dropped, spaces collapse,
-- the result is padded with one space on each side so that  wcim_norm_text(x) LIKE '% term %'  is an exact whole-token / whole-phrase test.
-- "+", "#" and "." inside a word are kept (c++, c#, .net, node.js). Letters of every script are kept: only the listed ASCII/typographic separators are replaced, so it does not depend on the database locale.
-- Mirrors apps/api/src/discovery/terms.ts (SEPARATORS). Additive: no table is changed. Depends on nothing.
BEGIN;
CREATE FUNCTION wcim_norm_text(t text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT ' ' || btrim(regexp_replace(regexp_replace(
           translate(lower(normalize(coalesce(t, ''), NFKC)), E',;:!?()[]{}"''/\\|<>=*@^~`&$%_-\u00a0\u2013\u2014\u2018\u2019\u201c\u201d\u2026', repeat(' ', 37)),
           '\.+(\s|$)', ' ', 'g'), '\s+', ' ', 'g')) || ' '
$$;
COMMIT;
-- Requirements: a UTF8 database (normalize() refuses other encodings) and a Unicode-aware lc_ctype for lower() of non-ASCII letters. Parity with the JavaScript side is TESTED, not assumed:
-- apps/api/tests/fixtures/norm-cases.json is run through both (terms.unit.test.ts and tests/pg/normalize.parity.integration.test.ts). Known, accepted divergences (not in the fixture):
-- special casing such as Turkish dotted I, German sharp s and Greek final sigma, where JavaScript and PostgreSQL lower() may differ.
