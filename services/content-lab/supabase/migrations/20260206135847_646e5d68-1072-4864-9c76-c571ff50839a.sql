-- pg_cron and pg_net are pre-installed on Supabase
-- No action needed

-- Create set_updated_at() function (used by later migrations)
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
