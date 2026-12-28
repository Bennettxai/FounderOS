-- Studio posting (spec/modules/M02-studio.md §4, fos_studio_post_runs).
-- The last failure that may have left the video live. A later error, a retry
-- or a new run replaces error but never this, so posting again keeps asking.

ALTER TABLE fos_studio_post_runs ADD COLUMN IF NOT EXISTS may_be_live text
    CHECK (may_be_live IS NULL OR length(may_be_live) <= 1000);
