
-- Create collections table
CREATE TABLE public.collections (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name text NOT NULL,
  color text NOT NULL DEFAULT '#6366f1',
  description text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Create collection_items table
CREATE TABLE public.collection_items (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  collection_id uuid NOT NULL REFERENCES public.collections(id) ON DELETE CASCADE,
  item_type text NOT NULL,
  item_id uuid NOT NULL,
  notes text,
  added_at timestamp with time zone NOT NULL DEFAULT now(),
  UNIQUE(collection_id, item_type, item_id)
);

-- Enable RLS
ALTER TABLE public.collections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collection_items ENABLE ROW LEVEL SECURITY;

-- RLS policies for collections
CREATE POLICY "Authenticated users can read collections" ON public.collections FOR SELECT USING (true);
CREATE POLICY "Authenticated users can insert collections" ON public.collections FOR INSERT WITH CHECK (true);
CREATE POLICY "Authenticated users can update collections" ON public.collections FOR UPDATE USING (true);
CREATE POLICY "Authenticated users can delete collections" ON public.collections FOR DELETE USING (true);

-- RLS policies for collection_items
CREATE POLICY "Authenticated users can read collection_items" ON public.collection_items FOR SELECT USING (true);
CREATE POLICY "Authenticated users can insert collection_items" ON public.collection_items FOR INSERT WITH CHECK (true);
CREATE POLICY "Authenticated users can delete collection_items" ON public.collection_items FOR DELETE USING (true);

-- Triggers for updated_at
CREATE TRIGGER update_collections_updated_at BEFORE UPDATE ON public.collections FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
