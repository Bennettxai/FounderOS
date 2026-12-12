
-- Step 1: Add 'facebook' to platform_type enum (must be committed separately)
DO $$ BEGIN
  ALTER TYPE public.platform_type ADD VALUE IF NOT EXISTS 'facebook';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
