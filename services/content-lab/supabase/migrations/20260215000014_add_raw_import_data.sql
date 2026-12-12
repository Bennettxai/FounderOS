-- Add raw_import_data JSONB column to creators table
-- Stores extra data from AI-parsed imports that doesn't fit the 9 mapped fields
ALTER TABLE public.creators
ADD COLUMN IF NOT EXISTS raw_import_data JSONB DEFAULT NULL;

COMMENT ON COLUMN public.creators.raw_import_data IS 'Extra data from AI-parsed imports (unmapped fields, extra context)';
