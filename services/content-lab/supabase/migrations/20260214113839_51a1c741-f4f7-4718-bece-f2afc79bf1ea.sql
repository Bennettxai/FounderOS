
-- Add missing columns to niches table
ALTER TABLE public.niches ADD COLUMN IF NOT EXISTS niche_type text DEFAULT 'niche';
ALTER TABLE public.niches ADD COLUMN IF NOT EXISTS icon_emoji text;
