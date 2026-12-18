BEGIN;
DROP INDEX IF EXISTS telegram_links_one_account;
DO $$ BEGIN
  IF to_regclass('public.telegram_links') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS telegram_links_tg ON telegram_links (telegram_user_id) WHERE telegram_user_id IS NOT NULL;
  END IF;
END $$;
COMMIT;
