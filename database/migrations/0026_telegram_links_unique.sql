-- 0026_telegram_links_unique.sql — a Telegram account can hold only one open link at a time, so a link cannot be claimed twice. Depends on 0025.
-- Row security for this table is applied on Supabase by database/supabase/0022_enable_rls_telegram.sql.
BEGIN;
DROP INDEX IF EXISTS telegram_links_tg;
CREATE UNIQUE INDEX telegram_links_one_account ON telegram_links (telegram_user_id) WHERE telegram_user_id IS NOT NULL;
COMMIT;
