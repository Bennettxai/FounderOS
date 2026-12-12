-- ============================================================================
-- Fix fn_sync_creator_to_signal to include workspace_id
--
-- The workspace_scoping migration made signals.workspace_id NOT NULL,
-- but the sync trigger was never updated to copy workspace_id from the
-- creator row. This causes NOT NULL violations when adding new signals.
-- ============================================================================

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
$$ LANGUAGE plpgsql;

NOTIFY pgrst, 'reload schema';
