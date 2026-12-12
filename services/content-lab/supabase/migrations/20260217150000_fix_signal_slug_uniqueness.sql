-- ============================================================================
-- Fix signals slug uniqueness: append creator ID suffix to prevent collisions
--
-- The sync trigger generates slugs from creator names, but multiple creators
-- can have the same name (e.g., adding the same handle twice after a failed
-- attempt), causing unique constraint violations on signals_slug_key.
--
-- Fix: Append first 8 chars of the creator's UUID to the slug.
-- Also clean up any orphan signals rows that don't have a matching creator.
-- ============================================================================

-- 1. Clean up orphan signals (no matching creator)
DELETE FROM public.signals s
WHERE NOT EXISTS (
  SELECT 1 FROM public.creators c WHERE c.id = s.id
);

-- 2. Fix the sync trigger to generate unique slugs
CREATE OR REPLACE FUNCTION public.fn_sync_creator_to_signal()
RETURNS TRIGGER AS $$
DECLARE
  v_slug TEXT;
BEGIN
  -- Generate base slug from name, append ID suffix for uniqueness
  v_slug := lower(regexp_replace(
    regexp_replace(NEW.name, '[^a-zA-Z0-9\s-]', '', 'g'),
    '\s+', '-', 'g'
  ));
  -- Append first 8 chars of UUID to guarantee uniqueness
  v_slug := v_slug || '-' || substr(NEW.id::text, 1, 8);

  INSERT INTO public.signals (id, name, slug, logo_url, is_active, added_by, notes, metadata, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.name,
    v_slug,
    NEW.avatar_url,
    COALESCE(NEW.is_active, true),
    NEW.added_by,
    NEW.notes,
    jsonb_build_object('tags', COALESCE(NEW.tags, '[]'::jsonb), 'category', NEW.category),
    NEW.created_at,
    NEW.updated_at
  )
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name,
    slug = EXCLUDED.slug,
    logo_url = EXCLUDED.logo_url,
    is_active = EXCLUDED.is_active,
    notes = EXCLUDED.notes,
    metadata = EXCLUDED.metadata,
    updated_at = EXCLUDED.updated_at;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 3. Fix existing signals with duplicate slugs by appending ID suffix
UPDATE public.signals s
SET slug = lower(regexp_replace(
  regexp_replace(s.name, '[^a-zA-Z0-9\s-]', '', 'g'),
  '\s+', '-', 'g'
)) || '-' || substr(s.id::text, 1, 8);

-- 4. Add workspace_id to signals table if missing (for workspace scoping)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'signals' AND column_name = 'workspace_id'
  ) THEN
    ALTER TABLE public.signals ADD COLUMN workspace_id UUID REFERENCES public.workspaces(id) ON DELETE CASCADE;
    CREATE INDEX IF NOT EXISTS idx_signals_workspace ON public.signals(workspace_id);
  END IF;
END $$;

-- 5. Backfill workspace_id from matching creators
UPDATE public.signals s
SET workspace_id = c.workspace_id
FROM public.creators c
WHERE s.id = c.id AND s.workspace_id IS NULL;

NOTIFY pgrst, 'reload schema';
