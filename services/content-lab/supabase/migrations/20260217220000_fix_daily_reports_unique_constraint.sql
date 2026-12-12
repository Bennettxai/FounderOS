-- Fix daily_reports unique constraint for multi-tenant support.
-- The original constraint was UNIQUE(report_date) which prevents
-- multiple workspaces from having reports on the same date.

-- Drop the old single-column unique constraint
ALTER TABLE public.daily_reports DROP CONSTRAINT IF EXISTS daily_reports_report_date_key;

-- Add composite unique constraint scoped to workspace
ALTER TABLE public.daily_reports
  ADD CONSTRAINT daily_reports_workspace_report_date_key
  UNIQUE (workspace_id, report_date);
