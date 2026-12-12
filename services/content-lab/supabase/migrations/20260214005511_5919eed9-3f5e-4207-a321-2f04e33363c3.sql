
-- Add missing platform_type enum values
DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'blog';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'reddit';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'substack';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'bluesky';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'threads';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'podcast';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'github';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Add missing columns to signal_feeds
ALTER TABLE public.signal_feeds 
  ADD COLUMN IF NOT EXISTS profile_url TEXT,
  ADD COLUMN IF NOT EXISTS feed_type TEXT;
