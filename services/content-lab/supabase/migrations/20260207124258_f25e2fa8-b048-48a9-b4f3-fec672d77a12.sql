-- pg_cron and pg_net are pre-installed on Supabase
-- No action needed

-- Grant usage to postgres user
GRANT USAGE ON SCHEMA cron TO postgres;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA cron TO postgres;

-- Enable realtime for posts table (live feed updates)
ALTER PUBLICATION supabase_realtime ADD TABLE public.posts;

-- Enable realtime for links table (RSS feed updates)
ALTER PUBLICATION supabase_realtime ADD TABLE public.links;

-- Enable realtime for creators table (new creator additions)
ALTER PUBLICATION supabase_realtime ADD TABLE public.creators;