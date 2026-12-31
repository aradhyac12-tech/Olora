-- 0010 trust visibility checks; run after migrations 0001-0010.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='show_trust_count') THEN
    RAISE EXCEPTION 'show_trust_count column missing';
  END IF;
  IF EXISTS (SELECT 1 FROM external_profiles WHERE platform='instagram') THEN
    RAISE EXCEPTION 'legacy Instagram identity rows should be retired';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='consents'::regclass AND conname='consents_consent_type_check') THEN
    RAISE EXCEPTION 'consent type constraint missing';
  END IF;
END $$;
ROLLBACK;
