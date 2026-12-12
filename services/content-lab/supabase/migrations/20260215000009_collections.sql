-- Collections: user-created folders/groups for organizing signals, posts, feeds
CREATE TABLE IF NOT EXISTS public.collections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  color text DEFAULT '#6366f1',
  icon text DEFAULT 'folder',
  description text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- Collection items: polymorphic join to signals (creators), posts, feeds
CREATE TABLE IF NOT EXISTS public.collection_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_id uuid NOT NULL REFERENCES public.collections(id) ON DELETE CASCADE,
  item_type text NOT NULL CHECK (item_type IN ('signal', 'post', 'feed')),
  item_id uuid NOT NULL,
  notes text,
  added_at timestamptz DEFAULT now(),
  UNIQUE (collection_id, item_type, item_id)
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_collection_items_collection ON public.collection_items(collection_id);
CREATE INDEX IF NOT EXISTS idx_collection_items_item ON public.collection_items(item_type, item_id);

-- RLS
ALTER TABLE public.collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collection_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow all for collections" ON public.collections FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow all for collection_items" ON public.collection_items FOR ALL USING (true) WITH CHECK (true);

-- Realtime
ALTER PUBLICATION supabase_realtime ADD TABLE public.collections;
ALTER PUBLICATION supabase_realtime ADD TABLE public.collection_items;
