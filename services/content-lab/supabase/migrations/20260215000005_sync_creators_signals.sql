-- ============================================================================
-- Sync creators → signals trigger
-- Ensures every creators row has a matching signals row (fixes FK violations
-- on signal_feeds.signal_id and signal_niches.signal_id after data wipe).
-- ============================================================================

-- Trigger function: on creators INSERT/UPDATE, upsert matching signals row
CREATE OR REPLACE FUNCTION public.fn_sync_creator_to_signal()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.signals (id, name, slug, logo_url, is_active, added_by, notes, metadata, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.name,
    lower(regexp_replace(regexp_replace(NEW.name, '[^a-zA-Z0-9\s-]', '', 'g'), '\s+', '-', 'g')),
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
    logo_url = EXCLUDED.logo_url,
    is_active = EXCLUDED.is_active,
    notes = EXCLUDED.notes,
    metadata = EXCLUDED.metadata,
    updated_at = EXCLUDED.updated_at;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Drop existing trigger if any, then create
DROP TRIGGER IF EXISTS trg_sync_creator_to_signal ON public.creators;

CREATE TRIGGER trg_sync_creator_to_signal
  AFTER INSERT OR UPDATE ON public.creators
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_sync_creator_to_signal();

-- Backfill: sync any existing creators that don't have a signals row
INSERT INTO public.signals (id, name, slug, logo_url, is_active, added_by, notes, metadata, created_at, updated_at)
SELECT
  c.id,
  c.name,
  lower(regexp_replace(regexp_replace(c.name, '[^a-zA-Z0-9\s-]', '', 'g'), '\s+', '-', 'g')),
  c.avatar_url,
  COALESCE(c.is_active, true),
  c.added_by,
  c.notes,
  jsonb_build_object('tags', COALESCE(c.tags, '[]'::jsonb), 'category', c.category),
  c.created_at,
  c.updated_at
FROM public.creators c
WHERE NOT EXISTS (SELECT 1 FROM public.signals s WHERE s.id = c.id)
ON CONFLICT (id) DO NOTHING;
