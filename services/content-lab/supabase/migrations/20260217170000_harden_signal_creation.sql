-- ============================================================================
-- Harden signal creation: fix UNIQUE constraints, make trigger SECURITY DEFINER
--
-- Issues fixed:
-- 1. signal_feeds UNIQUE(handle, platform) is global — should be workspace-scoped
-- 2. fn_sync_creator_to_signal should be SECURITY DEFINER for reliability
-- 3. Add defensive NULL check for workspace_id in trigger
-- ============================================================================

-- 1. Deduplicate signal_feeds before adding workspace-scoped UNIQUE constraints
-- Keep the oldest row (smallest id) for each (handle, platform, workspace_id) combo
DELETE FROM public.signal_feeds a
USING public.signal_feeds b
WHERE a.handle = b.handle
  AND a.platform = b.platform
  AND a.workspace_id = b.workspace_id
  AND a.id > b.id;

-- Also deduplicate (signal_id, platform, workspace_id)
DELETE FROM public.signal_feeds a
USING public.signal_feeds b
WHERE a.signal_id = b.signal_id
  AND a.platform = b.platform
  AND a.workspace_id = b.workspace_id
  AND a.id > b.id;

-- Drop any existing global constraints
ALTER TABLE public.signal_feeds DROP CONSTRAINT IF EXISTS signal_feeds_handle_platform_key;
ALTER TABLE public.signal_feeds DROP CONSTRAINT IF EXISTS signal_feeds_signal_id_platform_key;

-- Recreate as workspace-scoped
ALTER TABLE public.signal_feeds ADD CONSTRAINT signal_feeds_handle_platform_workspace_key UNIQUE(handle, platform, workspace_id);
ALTER TABLE public.signal_feeds ADD CONSTRAINT signal_feeds_signal_id_platform_workspace_key UNIQUE(signal_id, platform, workspace_id);

-- 2. Recreate trigger as SECURITY DEFINER with defensive workspace_id handling
CREATE OR REPLACE FUNCTION public.fn_sync_creator_to_signal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_slug TEXT;
BEGIN
  -- Skip if workspace_id is NULL (shouldn't happen, but defensive)
  IF NEW.workspace_id IS NULL THEN
    RAISE WARNING '[fn_sync_creator_to_signal] Skipping sync: workspace_id is NULL for creator %', NEW.id;
    RETURN NEW;
  END IF;

  -- Generate base slug from name, append ID suffix for uniqueness
  v_slug := lower(regexp_replace(
    regexp_replace(COALESCE(NEW.name, 'unknown'), '[^a-zA-Z0-9\s-]', '', 'g'),
    '\s+', '-', 'g'
  ));
  -- Append first 8 chars of UUID to guarantee uniqueness
  v_slug := v_slug || '-' || substr(NEW.id::text, 1, 8);

  INSERT INTO public.signals (id, name, slug, logo_url, is_active, added_by, notes, metadata, workspace_id, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.name,
    v_slug,
    NEW.avatar_url,
    COALESCE(NEW.is_active, true),
    NEW.added_by,
    NEW.notes,
    jsonb_build_object('tags', COALESCE(NEW.tags, '[]'::jsonb), 'category', NEW.category),
    NEW.workspace_id,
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
    workspace_id = EXCLUDED.workspace_id,
    updated_at = EXCLUDED.updated_at;
  RETURN NEW;
END;
$$;

-- 3. Clean up any remaining orphan signals
DELETE FROM public.signals s
WHERE NOT EXISTS (
  SELECT 1 FROM public.creators c WHERE c.id = s.id
);

NOTIFY pgrst, 'reload schema';
