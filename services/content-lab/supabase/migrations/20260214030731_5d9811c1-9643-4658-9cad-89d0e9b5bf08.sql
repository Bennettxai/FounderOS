
-- Create user_profiles table
CREATE TABLE public.user_profiles (
  id uuid NOT NULL PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '',
  role text NOT NULL DEFAULT 'creator_lead',
  focus_niches text[] NOT NULL DEFAULT '{}',
  avatar_url text,
  preferences jsonb NOT NULL DEFAULT '{}',
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can read own profile" ON public.user_profiles FOR SELECT USING (auth.uid() = id);
CREATE POLICY "Users can insert own profile" ON public.user_profiles FOR INSERT WITH CHECK (auth.uid() = id);
CREATE POLICY "Users can update own profile" ON public.user_profiles FOR UPDATE USING (auth.uid() = id);

CREATE TRIGGER update_user_profiles_updated_at BEFORE UPDATE ON public.user_profiles FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Create pipeline_runs table
CREATE TABLE public.pipeline_runs (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  pipeline_type text NOT NULL,
  trigger_type text NOT NULL DEFAULT 'cron',
  status text NOT NULL DEFAULT 'running',
  started_at timestamp with time zone NOT NULL DEFAULT now(),
  completed_at timestamp with time zone,
  items_processed integer DEFAULT 0,
  items_failed integer DEFAULT 0,
  items_skipped integer DEFAULT 0,
  duration_ms integer,
  error_message text,
  error_details jsonb,
  metadata jsonb DEFAULT '{}'
);

ALTER TABLE public.pipeline_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read pipeline_runs" ON public.pipeline_runs FOR SELECT USING (true);

ALTER PUBLICATION supabase_realtime ADD TABLE public.pipeline_runs;

-- Create analysis_queue table
CREATE TABLE public.analysis_queue (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  priority integer NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  queued_at timestamp with time zone NOT NULL DEFAULT now(),
  claimed_at timestamp with time zone,
  completed_at timestamp with time zone,
  error_message text,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE public.analysis_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read analysis_queue" ON public.analysis_queue FOR SELECT USING (true);

CREATE INDEX idx_analysis_queue_status ON public.analysis_queue(status);
CREATE INDEX idx_analysis_queue_post_id ON public.analysis_queue(post_id);

ALTER PUBLICATION supabase_realtime ADD TABLE public.analysis_queue;

-- Create transcript_queue table
CREATE TABLE public.transcript_queue (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  post_id uuid NOT NULL REFERENCES public.posts(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending',
  priority integer NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  queued_at timestamp with time zone NOT NULL DEFAULT now(),
  claimed_at timestamp with time zone,
  completed_at timestamp with time zone,
  error_message text,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE public.transcript_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Authenticated users can read transcript_queue" ON public.transcript_queue FOR SELECT USING (true);

CREATE INDEX idx_transcript_queue_status ON public.transcript_queue(status);

ALTER PUBLICATION supabase_realtime ADD TABLE public.transcript_queue;
