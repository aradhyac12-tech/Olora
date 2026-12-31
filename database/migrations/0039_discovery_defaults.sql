-- 0039: people are findable by default, with one privacy switch; one central eligibility rule.
-- Legacy accounts are handled by what the stored value MEANS, never blindly:
--   * discoverable = false stays false (it may be an explicit choice, or an onboarding default we cannot tell apart). Those people get a one-time in-app notice, and nothing is exposed until they say so.
--   * discoverable = true but findable_by_name = false and the person changed that setting themselves (audit row) -> they wanted to hide: they become private (discoverable = false) and are told.
--   * discoverable = true and findable_by_name = false WITHOUT audit proof is ambiguous -> private + notice (never silently exposed by name).
ALTER TABLE users ADD COLUMN IF NOT EXISTS discovery_notice_pending boolean NOT NULL DEFAULT false;

UPDATE users u SET discoverable = false, findable_by_name = false, discovery_notice_pending = true
 WHERE u.discoverable AND NOT u.findable_by_name
   AND EXISTS (SELECT 1 FROM trust_audit_events e WHERE e.event_type = 'trust_privacy_changed' AND e.actor_id = u.id AND e.metadata ->> 'findableByName' = 'false');
-- CONSERVATIVE POLICY (Phase 2): discoverable = true with findable_by_name = false and NO audit proof is AMBIGUOUS (a deliberate opt-out whose audit row is missing looks identical to
-- an old default). Missing audit data is never read as consent: these accounts become private and get the one-time notice, where they can choose to be found.
UPDATE users SET discoverable = false, findable_by_name = false, discovery_notice_pending = (account_status = 'active' AND username IS NOT NULL) WHERE discoverable AND NOT findable_by_name;
UPDATE users SET discovery_notice_pending = true WHERE NOT discoverable AND account_status = 'active' AND username IS NOT NULL;

ALTER TABLE users ALTER COLUMN discoverable SET DEFAULT true;
ALTER TABLE users ALTER COLUMN findable_by_name SET DEFAULT true;
COMMENT ON COLUMN users.findable_by_name IS 'Retired as a separate switch (0039): name search follows users.discoverable. Kept so older readers still work.';

-- The one eligibility rule for "may this viewer be shown this person". Application SQL uses the same predicate (apps/api/src/discovery/eligibility.ts).
CREATE OR REPLACE FUNCTION wcim_discovery_eligible(viewer uuid, target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM users t WHERE t.id = target AND t.id <> viewer AND t.account_status = 'active' AND t.discoverable AND t.username IS NOT NULL)
     AND NOT wcim_users_blocked(target, viewer)
     AND NOT wcim_has_restriction(target, ARRAY['suspend_temporary','suspend_permanent','restrict_profile'])
$$;
-- May this member be the middle of a path (vouch / carry an introduction)? Introductions suspended counts, as does any suspension.
CREATE OR REPLACE FUNCTION wcim_can_connect_through(m uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM users x WHERE x.id = m AND x.account_status = 'active' AND x.accepts_introductions)
     AND NOT wcim_has_restriction(m, ARRAY['suspend_temporary','suspend_permanent','suspend_introductions'])
$$;

-- ------------------------------------------------------------------ University evidence integrity
-- Identity binding: the name on a document is compared with a VERIFIED identity (identity_checks) when there is one; otherwise with the editable display name,
-- which is recorded as the weaker basis and can never lead to institution_confirmed.
ALTER TABLE affiliation_evidence
  ADD COLUMN IF NOT EXISTS identity_basis text NOT NULL DEFAULT 'display_name' CHECK (identity_basis IN ('display_name','verified_identity')),
  ADD COLUMN IF NOT EXISTS first_reviewer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS issuer text CHECK (issuer IS NULL OR length(issuer) BETWEEN 2 AND 160),
  ADD COLUMN IF NOT EXISTS evidence_reference text CHECK (evidence_reference IS NULL OR length(evidence_reference) BETWEEN 3 AND 300),
  ADD COLUMN IF NOT EXISTS verification_source text CHECK (verification_source IS NULL OR verification_source IN ('issuer_website','signature_validation','institution_statement')),
  ADD COLUMN IF NOT EXISTS signature_result text CHECK (signature_result IS NULL OR signature_result IN ('not_applicable','valid')),
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
-- institution_confirmed needs: a verified identity, a first reviewer who marked it reviewed and a DIFFERENT second reviewer who confirmed it, and the proof recorded.
-- NOT VALID: rows written before this migration are not re-checked; every new or changed row is.
DO $c$ BEGIN
  ALTER TABLE affiliation_evidence ADD CONSTRAINT evidence_confirmed_two_reviewers_proof CHECK (status <> 'institution_confirmed' OR (
    identity_basis = 'verified_identity' AND first_reviewer_id IS NOT NULL AND reviewer_id IS NOT NULL AND first_reviewer_id <> reviewer_id
    AND issuer IS NOT NULL AND evidence_reference IS NOT NULL AND verification_source IS NOT NULL AND signature_result IS NOT NULL AND confirmed_at IS NOT NULL)) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $c$;

-- Providers: signed assertions are NOT implemented anywhere (no verifier exists), so no provider may claim them. issuer_verifiable is an operator's statement
-- that the institution publishes a way to check its documents independently (a public verification page); it is false until someone has actually confirmed that.
ALTER TABLE verification_providers ADD COLUMN IF NOT EXISTS issuer_verifiable boolean NOT NULL DEFAULT false;
UPDATE verification_providers SET signed_assertion_supported = false WHERE signed_assertion_supported;
DO $c$ BEGIN
  ALTER TABLE verification_providers ADD CONSTRAINT providers_no_unbuilt_assertions CHECK (NOT signed_assertion_supported) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $c$;
