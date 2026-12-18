# Keep the API awake

`ops/supabase-keepalive.sql` makes Supabase call `https://olora-api.onrender.com/healthz` every 10 minutes (pg_cron + pg_net). `/healthz` is public and never touches the database, so no key or password is involved.

Steps: open the Supabase dashboard of any project you own → SQL editor → paste the file → Run. Use the check queries at the bottom of the file.

Notes: this keeps a free Render instance from sleeping (first request no longer waits ~30 s). It uses your Render free hours, so one always-on service uses ~730 h a month, which is more than the 750 h free pool only if you run a second service; suspend `olora-api-staging`. A paid Render plan removes the need for this. Do not run this on the OLOra production database.
