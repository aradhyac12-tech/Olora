-- 0038_university_connect.sql — University Connect: a structured institution directory, a user-authorised portal-evidence provider (MyEDU / OshSU),
-- education and occupation records, private encrypted evidence, a server-enforced evidence state machine, reviews, appeals and an access log.
-- Depends on 0011 (institutions, affiliations, staff_roles, trust_audit_events). It EXTENDS those; it does not replace them.
-- Nothing here stores a MyEDU password, cookie or token. The provider row cannot even be configured to scrape or collect credentials (CHECKs below).
BEGIN;

-- ------------------------------------------------------------------ staff: a dedicated, least-privilege reviewer role that can be suspended
ALTER TABLE staff_roles DROP CONSTRAINT IF EXISTS staff_roles_role_check;
ALTER TABLE staff_roles ADD CONSTRAINT staff_roles_role_check CHECK (role IN ('admin','moderator','identity_reviewer','analyst','verification_reviewer'));
ALTER TABLE staff_roles ADD COLUMN IF NOT EXISTS suspended_at timestamptz;

-- ------------------------------------------------------------------ directory (extends institutions)
ALTER TABLE institutions
  ADD COLUMN IF NOT EXISTS name_local text, ADD COLUMN IF NOT EXISTS name_en text, ADD COLUMN IF NOT EXISTS name_ru text,
  ADD COLUMN IF NOT EXISTS country char(2) CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'), ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS website text CHECK (website IS NULL OR website ~ '^https://[^[:space:]]+$'),
  ADD COLUMN IF NOT EXISTS external_ids jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(external_ids) = 'object'),
  ADD COLUMN IF NOT EXISTS provenance text NOT NULL DEFAULT 'unconfirmed' CHECK (provenance IN ('unconfirmed','public_source','institution_issued')),
  ADD COLUMN IF NOT EXISTS provenance_note text CHECK (provenance_note IS NULL OR length(provenance_note) <= 300),
  ADD COLUMN IF NOT EXISTS last_verified_at timestamptz, ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;

-- Aliases are unique across the whole directory after normalisation, which is what prevents "OshSU" / "Osh State University" duplicates.
CREATE TABLE IF NOT EXISTS institution_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  alias text NOT NULL CHECK (length(btrim(alias)) BETWEEN 2 AND 160),
  alias_norm text NOT NULL CHECK (alias_norm = lower(btrim(alias_norm)) AND length(alias_norm) >= 2),
  language text CHECK (language IS NULL OR language ~ '^[a-z]{2}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS institution_aliases_norm_uq ON institution_aliases (alias_norm);
CREATE INDEX IF NOT EXISTS institution_aliases_inst_idx ON institution_aliases (institution_id);

CREATE TABLE IF NOT EXISTS institution_campuses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 160), city text, provenance text NOT NULL DEFAULT 'unconfirmed' CHECK (provenance IN ('unconfirmed','public_source','institution_issued')),
  active boolean NOT NULL DEFAULT true);
CREATE UNIQUE INDEX IF NOT EXISTS institution_campuses_uq ON institution_campuses (institution_id, lower(btrim(name)));
CREATE TABLE IF NOT EXISTS institution_faculties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  campus_id uuid REFERENCES institution_campuses(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 200), provenance text NOT NULL DEFAULT 'unconfirmed' CHECK (provenance IN ('unconfirmed','public_source','institution_issued')),
  active boolean NOT NULL DEFAULT true);
CREATE UNIQUE INDEX IF NOT EXISTS institution_faculties_uq ON institution_faculties (institution_id, lower(btrim(name)));
CREATE TABLE IF NOT EXISTS institution_departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), faculty_id uuid NOT NULL REFERENCES institution_faculties(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 200), provenance text NOT NULL DEFAULT 'unconfirmed' CHECK (provenance IN ('unconfirmed','public_source','institution_issued')),
  active boolean NOT NULL DEFAULT true);
CREATE UNIQUE INDEX IF NOT EXISTS institution_departments_uq ON institution_departments (faculty_id, lower(btrim(name)));
CREATE TABLE IF NOT EXISTS institution_programmes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), faculty_id uuid NOT NULL REFERENCES institution_faculties(id) ON DELETE CASCADE,
  department_id uuid REFERENCES institution_departments(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 200), degree_type text CHECK (degree_type IS NULL OR degree_type IN ('certificate','diploma','bachelor','specialist','master','doctorate','other')),
  provenance text NOT NULL DEFAULT 'unconfirmed' CHECK (provenance IN ('unconfirmed','public_source','institution_issued')), active boolean NOT NULL DEFAULT true);
CREATE UNIQUE INDEX IF NOT EXISTS institution_programmes_uq ON institution_programmes (faculty_id, lower(btrim(name)), coalesce(degree_type, ''));

-- ------------------------------------------------------------------ providers. The CHECKs make the "no scraping, no credentials" promise structural.
CREATE TABLE IF NOT EXISTS verification_providers (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9_]{3,40}$'),
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE CASCADE,
  provider_kind text NOT NULL CHECK (provider_kind IN ('user_authorized_portal_evidence','oidc','saml','official_api','signed_assertion','verifiable_credential','verification_url','email','document','manual_review')),
  portal_url text CHECK (portal_url IS NULL OR portal_url ~ '^https://[^[:space:]]+$'),
  auth_integration text NOT NULL DEFAULT 'none' CHECK (auth_integration IN ('none','oidc','saml')),
  api_integration text NOT NULL DEFAULT 'none' CHECK (api_integration IN ('none','official_api')),
  automated_scraping boolean NOT NULL DEFAULT false CHECK (automated_scraping = false),
  credential_collection boolean NOT NULL DEFAULT false CHECK (credential_collection = false),
  evidence_submission boolean NOT NULL DEFAULT true, manual_review_fallback boolean NOT NULL DEFAULT true,
  signed_assertion_supported boolean NOT NULL DEFAULT false,
  endorsed_by_institution boolean NOT NULL DEFAULT false,
  instructions jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(instructions) = 'object'),
  active boolean NOT NULL DEFAULT true,
  CONSTRAINT provider_portal_needs_none CHECK (provider_kind <> 'user_authorized_portal_evidence' OR (auth_integration = 'none' AND api_integration = 'none' AND portal_url IS NOT NULL)));

-- ------------------------------------------------------------------ education and occupation (separate, many per person, per-field visibility, default private)
CREATE TABLE IF NOT EXISTS education_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES institutions(id) ON DELETE RESTRICT,
  campus_id uuid REFERENCES institution_campuses(id) ON DELETE SET NULL, faculty_id uuid REFERENCES institution_faculties(id) ON DELETE SET NULL,
  department_id uuid REFERENCES institution_departments(id) ON DELETE SET NULL, programme_id uuid REFERENCES institution_programmes(id) ON DELETE SET NULL,
  degree_type text CHECK (degree_type IS NULL OR degree_type IN ('certificate','diploma','bachelor','specialist','master','doctorate','other')),
  field_of_study text CHECK (field_of_study IS NULL OR length(field_of_study) BETWEEN 2 AND 120),
  affiliation_type text NOT NULL CHECK (affiliation_type IN ('current','former','graduate','other')),
  start_year smallint CHECK (start_year BETWEEN 1950 AND 2100), expected_year smallint CHECK (expected_year BETWEEN 1950 AND 2100), completion_year smallint CHECK (completion_year BETWEEN 1950 AND 2100),
  verification_level text NOT NULL DEFAULT 'self_declared' CHECK (verification_level IN ('self_declared','portal_evidence_submitted','document_review_pending','document_reviewed','institution_confirmed','rejected','expired','revoked')),
  evidence_at timestamptz, verification_expires_at timestamptz,
  show_institution boolean NOT NULL DEFAULT false, show_faculty boolean NOT NULL DEFAULT false, show_programme boolean NOT NULL DEFAULT false,
  show_status boolean NOT NULL DEFAULT false, show_years boolean NOT NULL DEFAULT false, show_badge boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT edu_years_ordered CHECK (completion_year IS NULL OR start_year IS NULL OR completion_year >= start_year),
  CONSTRAINT edu_confirmed_dated CHECK (verification_level NOT IN ('document_reviewed','institution_confirmed') OR (evidence_at IS NOT NULL AND verification_expires_at IS NOT NULL)));
CREATE INDEX IF NOT EXISTS education_user_idx ON education_records (user_id);
CREATE INDEX IF NOT EXISTS education_inst_idx ON education_records (institution_id, faculty_id) WHERE show_institution;

CREATE TABLE IF NOT EXISTS occupation_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profession text CHECK (profession IS NULL OR length(profession) BETWEEN 2 AND 120), job_title text CHECK (job_title IS NULL OR length(job_title) BETWEEN 2 AND 120),
  industry text CHECK (industry IS NULL OR length(industry) BETWEEN 2 AND 120), employer text CHECK (employer IS NULL OR length(employer) BETWEEN 2 AND 120),
  employment_status text NOT NULL CHECK (employment_status IN ('employed','self_employed','seeking','retired','other')),
  work_location text CHECK (work_location IS NULL OR length(work_location) BETWEEN 2 AND 120), qualifications text CHECK (qualifications IS NULL OR length(qualifications) <= 300),
  -- No path exists in this release to verify an occupation, so the only status is self-declared. A student is never classified as a professional.
  verification_status text NOT NULL DEFAULT 'self_declared' CHECK (verification_status = 'self_declared'),
  show_occupation boolean NOT NULL DEFAULT false, show_employer boolean NOT NULL DEFAULT false, show_location boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT occ_something CHECK (profession IS NOT NULL OR job_title IS NOT NULL));
CREATE INDEX IF NOT EXISTS occupation_user_idx ON occupation_records (user_id);

-- ------------------------------------------------------------------ verification sessions: one-time challenge bound to the account
CREATE TABLE IF NOT EXISTS verification_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider_id text NOT NULL REFERENCES verification_providers(id), education_record_id uuid NOT NULL REFERENCES education_records(id) ON DELETE CASCADE,
  challenge_hash text NOT NULL CHECK (challenge_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','used','expired','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, used_at timestamptz,
  CONSTRAINT vsession_short CHECK (expires_at > created_at AND expires_at <= created_at + interval '2 hours'),
  CONSTRAINT vsession_used_dated CHECK (status <> 'used' OR used_at IS NOT NULL));
-- one open session per education record: two concurrent starts cannot both succeed
CREATE UNIQUE INDEX IF NOT EXISTS vsession_one_open_uq ON verification_sessions (education_record_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS vsession_user_idx ON verification_sessions (user_id, created_at DESC);

-- ------------------------------------------------------------------ evidence: private, application-encrypted, never in a public query
CREATE TABLE IF NOT EXISTS affiliation_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  education_record_id uuid NOT NULL REFERENCES education_records(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES verification_sessions(id), provider_id text NOT NULL REFERENCES verification_providers(id),
  evidence_type text NOT NULL CHECK (evidence_type IN ('student_status_certificate','education_certificate','digital_certificate','qr_student_document','signed_pdf','other_approved')),
  status text NOT NULL DEFAULT 'portal_evidence_submitted' CHECK (status IN ('portal_evidence_submitted','document_review_pending','document_reviewed','institution_confirmed','rejected','expired','revoked','withdrawn')),
  mime text NOT NULL CHECK (mime IN ('application/pdf','image/jpeg','image/png')), byte_size integer NOT NULL CHECK (byte_size BETWEEN 100 AND 6291456),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  blob bytea, iv bytea CHECK (iv IS NULL OR octet_length(iv) = 12), auth_tag bytea CHECK (auth_tag IS NULL OR octet_length(auth_tag) = 16), key_version smallint NOT NULL DEFAULT 1,
  -- cheap, synchronous, non-authoritative checks (magic bytes, PDF structure flags, name pre-check). Never raw text, never an ID number.
  checks jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(checks) = 'object'),
  identity_match text NOT NULL DEFAULT 'unknown' CHECK (identity_match IN ('unknown','match','ambiguous','mismatch')),
  -- how the institution's authorship was established. 'none' means a human looked at it and that is all anyone may claim.
  independent_verification text NOT NULL DEFAULT 'none' CHECK (independent_verification IN ('none','digital_signature','issuer_verification_link','institution_assertion')),
  document_issued_on date, valid_until timestamptz,
  reviewer_id uuid REFERENCES users(id) ON DELETE SET NULL, assigned_to uuid REFERENCES users(id) ON DELETE SET NULL, decided_at timestamptz, reason_code text CHECK (reason_code IS NULL OR reason_code ~ '^[a-z_]{3,40}$'),
  retention_until timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  -- the bytes exist exactly while the evidence is live; withdrawn, expired-and-purged or deleted evidence keeps its row but not its content
  CONSTRAINT evidence_blob_pairs CHECK ((blob IS NULL) = (iv IS NULL) AND (blob IS NULL) = (auth_tag IS NULL)),
  CONSTRAINT evidence_confirmed_needs_proof CHECK (status <> 'institution_confirmed' OR (independent_verification <> 'none' AND identity_match = 'match' AND valid_until IS NOT NULL)),
  CONSTRAINT evidence_reviewed_needs_identity CHECK (status NOT IN ('document_reviewed','institution_confirmed') OR (identity_match IN ('match','ambiguous') AND decided_at IS NOT NULL AND reviewer_id IS NOT NULL)));
CREATE INDEX IF NOT EXISTS evidence_queue_idx ON affiliation_evidence (created_at) WHERE status = 'document_review_pending';
CREATE INDEX IF NOT EXISTS evidence_user_idx ON affiliation_evidence (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS evidence_retention_idx ON affiliation_evidence (retention_until) WHERE blob IS NOT NULL;
-- the same file cannot back two different accounts at once (duplicate detection); the same account may re-submit after a rejection
CREATE UNIQUE INDEX IF NOT EXISTS evidence_one_live_hash_uq ON affiliation_evidence (content_sha256) WHERE status IN ('portal_evidence_submitted','document_review_pending','document_reviewed','institution_confirmed');
CREATE UNIQUE INDEX IF NOT EXISTS evidence_one_live_per_record_uq ON affiliation_evidence (education_record_id) WHERE status IN ('portal_evidence_submitted','document_review_pending','document_reviewed','institution_confirmed');

-- The state machine lives in the database so that no code path, present or future, can skip a step.
CREATE OR REPLACE FUNCTION wcim_evidence_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = OLD.status THEN RETURN NEW; END IF;
  IF NOT (
       (OLD.status = 'portal_evidence_submitted' AND NEW.status IN ('document_review_pending','rejected','withdrawn'))
    OR (OLD.status = 'document_review_pending'   AND NEW.status IN ('document_reviewed','institution_confirmed','rejected','withdrawn'))
    OR (OLD.status = 'document_reviewed'         AND NEW.status IN ('institution_confirmed','revoked','expired','withdrawn'))
    OR (OLD.status = 'institution_confirmed'     AND NEW.status IN ('revoked','expired','withdrawn'))
    OR (OLD.status = 'rejected'                  AND NEW.status IN ('document_review_pending'))   -- only through an upheld appeal
  ) THEN RAISE EXCEPTION 'invalid evidence transition % -> %', OLD.status, NEW.status USING ERRCODE = 'check_violation'; END IF;
  IF NEW.status IN ('withdrawn','revoked','expired','rejected') THEN NEW.blob := CASE WHEN NEW.status = 'rejected' THEN NEW.blob ELSE NULL END; NEW.iv := CASE WHEN NEW.status = 'rejected' THEN NEW.iv ELSE NULL END; NEW.auth_tag := CASE WHEN NEW.status = 'rejected' THEN NEW.auth_tag ELSE NULL END; END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS evidence_transition ON affiliation_evidence;
CREATE TRIGGER evidence_transition BEFORE UPDATE ON affiliation_evidence FOR EACH ROW EXECUTE FUNCTION wcim_evidence_transition();

-- ------------------------------------------------------------------ reviews, appeals and the access log (append-only)
CREATE TABLE IF NOT EXISTS verification_reviews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, evidence_id uuid NOT NULL REFERENCES affiliation_evidence(id) ON DELETE CASCADE,
  reviewer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  decision text NOT NULL CHECK (decision IN ('assign','mark_reviewed','confirm_institution','reject','request_more','revoke','appeal_upheld','appeal_denied')),
  from_status text, to_status text, reason_code text CHECK (reason_code IS NULL OR reason_code ~ '^[a-z_]{3,40}$'),
  justification text CHECK (justification IS NULL OR length(justification) BETWEEN 10 AND 600), created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT review_confirm_justified CHECK (decision NOT IN ('confirm_institution','revoke','appeal_upheld','appeal_denied') OR justification IS NOT NULL));
CREATE INDEX IF NOT EXISTS verification_reviews_ev_idx ON verification_reviews (evidence_id, id);
CREATE TRIGGER verification_reviews_no_update BEFORE UPDATE ON verification_reviews FOR EACH ROW EXECUTE FUNCTION wcim_append_only_nullable_refs();
CREATE OR REPLACE FUNCTION wcim_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF pg_trigger_depth() > 1 THEN RETURN OLD; END IF; -- a cascade from deleting the account or the evidence row is the only permitted removal
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'check_violation'; END $$;
CREATE TRIGGER verification_reviews_no_delete BEFORE DELETE ON verification_reviews FOR EACH ROW EXECUTE FUNCTION wcim_no_delete();

CREATE TABLE IF NOT EXISTS verification_appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), evidence_id uuid NOT NULL REFERENCES affiliation_evidence(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, note text NOT NULL CHECK (length(note) BETWEEN 10 AND 600),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','upheld','denied')), decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz);
CREATE UNIQUE INDEX IF NOT EXISTS verification_appeals_one_open_uq ON verification_appeals (evidence_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS evidence_access_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, evidence_id uuid NOT NULL REFERENCES affiliation_evidence(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL, action text NOT NULL CHECK (action IN ('view_case','download','decision','owner_download','purge')),
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS evidence_access_ev_idx ON evidence_access_log (evidence_id, id);
CREATE INDEX IF NOT EXISTS evidence_access_actor_idx ON evidence_access_log (actor_id, created_at);
CREATE TRIGGER evidence_access_no_update BEFORE UPDATE ON evidence_access_log FOR EACH ROW EXECUTE FUNCTION wcim_append_only_nullable_refs();
CREATE TRIGGER evidence_access_no_delete BEFORE DELETE ON evidence_access_log FOR EACH ROW EXECUTE FUNCTION wcim_no_delete();

-- ------------------------------------------------------------------ seed: OshSU and its MyEDU provider. Only what is publicly known; everything else is 'unconfirmed' and can be corrected by an administrator.
-- A function so that it is idempotent and so that tests, which truncate institutions, can restore it.
CREATE OR REPLACE FUNCTION wcim_seed_oshsu() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
INSERT INTO institutions (name, type, status, name_en, name_local, country, city, website, provenance, provenance_note)
  SELECT 'Osh State University', 'university', 'approved', 'Osh State University', 'Ош мамлекеттик университети', 'KG', 'Osh', 'https://oshsu.kg/', 'unconfirmed',
         'Names and website seeded from public information; not confirmed by the university. Faculties and programmes are deliberately NOT seeded.'
   WHERE NOT EXISTS (SELECT 1 FROM institutions WHERE lower(btrim(name)) = 'osh state university');
INSERT INTO institution_aliases (institution_id, alias, alias_norm, language)
  SELECT i.id, a.alias, lower(a.alias), a.lang FROM institutions i, (VALUES ('OshSU','en'),('Osh State University','en'),('Ошский государственный университет','ru'),('ОшГУ','ru'),('Ош мамлекеттик университети','ky'),('ОшМУ','ky')) AS a(alias, lang)
   WHERE lower(btrim(i.name)) = 'osh state university' ON CONFLICT DO NOTHING;
INSERT INTO verification_providers (id, institution_id, provider_kind, portal_url, auth_integration, api_integration, automated_scraping, credential_collection, evidence_submission, manual_review_fallback, signed_assertion_supported, endorsed_by_institution, instructions)
  SELECT 'myedu_oshsu', i.id, 'user_authorized_portal_evidence', 'https://myedu.oshsu.kg/#/', 'none', 'none', false, false, true, true, false, false,
         '{"steps":["Open the official MyEDU portal and sign in there yourself.","Look in the portal, or in the university''s own certificate service, for an official student-status or education certificate. Not every student can obtain every document; use whichever the university gives you.","Download it as a PDF if you can. Do not send a screenshot of the portal: a screenshot cannot be checked and will only ever be reviewed by a person.","Return here and upload that document."],"availability":"Which certificate is available to you is decided by the university and may differ by programme."}'::jsonb
    FROM institutions i WHERE lower(btrim(i.name)) = 'osh state university' ON CONFLICT (id) DO NOTHING;
END $f$;
SELECT wcim_seed_oshsu();

COMMIT;
