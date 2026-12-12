
-- Niches table
CREATE TABLE public.niches (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  color TEXT,
  parent_id UUID REFERENCES public.niches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.niches ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read access" ON public.niches FOR SELECT USING (true);
CREATE POLICY "Authenticated users can insert niches" ON public.niches FOR INSERT WITH CHECK (true);
CREATE POLICY "Authenticated users can update niches" ON public.niches FOR UPDATE USING (true);

-- Signal feeds table (one signal/creator can have many platform feeds)
CREATE TABLE public.signal_feeds (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  signal_id UUID NOT NULL REFERENCES public.creators(id) ON DELETE CASCADE,
  handle TEXT NOT NULL,
  platform TEXT NOT NULL,
  feed_url TEXT,
  avatar_url TEXT,
  bio TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  scrape_interval TEXT NOT NULL DEFAULT '60m',
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.signal_feeds ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read access" ON public.signal_feeds FOR SELECT USING (true);
CREATE POLICY "Authenticated users can insert signal_feeds" ON public.signal_feeds FOR INSERT WITH CHECK (true);
CREATE POLICY "Authenticated users can update signal_feeds" ON public.signal_feeds FOR UPDATE USING (true);
CREATE POLICY "Authenticated users can delete signal_feeds" ON public.signal_feeds FOR DELETE USING (true);

-- Signal-niches junction table (many-to-many)
CREATE TABLE public.signal_niches (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  signal_id UUID NOT NULL REFERENCES public.creators(id) ON DELETE CASCADE,
  niche_id UUID NOT NULL REFERENCES public.niches(id) ON DELETE CASCADE,
  UNIQUE(signal_id, niche_id)
);
ALTER TABLE public.signal_niches ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read access" ON public.signal_niches FOR SELECT USING (true);
CREATE POLICY "Authenticated users can insert signal_niches" ON public.signal_niches FOR INSERT WITH CHECK (true);
CREATE POLICY "Authenticated users can delete signal_niches" ON public.signal_niches FOR DELETE USING (true);

-- Bundles table
CREATE TABLE public.bundles (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  icon_emoji TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.bundles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read access" ON public.bundles FOR SELECT USING (true);
CREATE POLICY "Authenticated users can insert bundles" ON public.bundles FOR INSERT WITH CHECK (true);
CREATE POLICY "Authenticated users can update bundles" ON public.bundles FOR UPDATE USING (true);
CREATE POLICY "Authenticated users can delete bundles" ON public.bundles FOR DELETE USING (true);

-- Bundle-feeds junction table
CREATE TABLE public.bundle_feeds (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  bundle_id UUID NOT NULL REFERENCES public.bundles(id) ON DELETE CASCADE,
  signal_feed_id UUID NOT NULL REFERENCES public.signal_feeds(id) ON DELETE CASCADE,
  UNIQUE(bundle_id, signal_feed_id)
);
ALTER TABLE public.bundle_feeds ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read access" ON public.bundle_feeds FOR SELECT USING (true);
CREATE POLICY "Authenticated users can insert bundle_feeds" ON public.bundle_feeds FOR INSERT WITH CHECK (true);
CREATE POLICY "Authenticated users can delete bundle_feeds" ON public.bundle_feeds FOR DELETE USING (true);

-- Triggers for updated_at
CREATE TRIGGER update_niches_updated_at BEFORE UPDATE ON public.niches FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_signal_feeds_updated_at BEFORE UPDATE ON public.signal_feeds FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
CREATE TRIGGER update_bundles_updated_at BEFORE UPDATE ON public.bundles FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
