-- M02 Studio: open-ended uploads (the grade handoff's graded.tgz). The Mac
-- doesn't know the tarball's size when FounderOS opens the upload at claim,
-- so an open-ended upload takes parts of chunk_bytes with a shorter last part
-- and settles size_bytes and parts_total on complete. parts_total is the cap
-- while it's open.
ALTER TABLE fos_studio_uploads ADD COLUMN IF NOT EXISTS size_open boolean NOT NULL DEFAULT false;
