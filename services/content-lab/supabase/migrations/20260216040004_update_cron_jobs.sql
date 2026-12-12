-- Update RSS feed fetch cron to use the fan-out coordinator instead of direct fetch-rss
SELECT cron.unschedule('rss-feed-fetch');

SELECT cron.schedule(
  'rss-feed-fetch',
  '0 */2 * * *',
  $$
  SELECT net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/feed-coordinator',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $$
);

-- Schedule post archival daily at 3:00 AM UTC
SELECT cron.schedule(
  'archive-old-posts',
  '0 3 * * *',
  $$
  SELECT net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/archive-old-posts',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := '{"retention_days": 90}'::jsonb
  );
  $$
);
