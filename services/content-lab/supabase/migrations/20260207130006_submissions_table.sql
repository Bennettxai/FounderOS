-- Submissions table for user-contributed intelligence
CREATE TABLE IF NOT EXISTS submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT,
  email TEXT,
  provider_name TEXT NOT NULL,
  information TEXT NOT NULL,
  supporting_urls TEXT,
  can_contact BOOLEAN DEFAULT true,
  status TEXT DEFAULT 'pending' CHECK (status IN ('pending', 'reviewed', 'approved', 'rejected')),
  reviewed_by TEXT,
  review_notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- Enable RLS
ALTER TABLE submissions ENABLE ROW LEVEL SECURITY;

-- Anyone can insert submissions
CREATE POLICY "Anyone can submit" ON submissions
  FOR INSERT WITH CHECK (true);

-- Only authenticated users with service role can read/update
CREATE POLICY "Service role can read submissions" ON submissions
  FOR SELECT USING (auth.role() = 'service_role');

CREATE POLICY "Service role can update submissions" ON submissions
  FOR UPDATE USING (auth.role() = 'service_role');

-- Updated_at trigger
CREATE TRIGGER update_submissions_updated_at
  BEFORE UPDATE ON submissions
  FOR EACH ROW
  EXECUTE FUNCTION update_updated_at_column();

-- Index on status for filtering
CREATE INDEX idx_submissions_status ON submissions(status);
CREATE INDEX idx_submissions_created_at ON submissions(created_at DESC);
