-- M02 Studio (coordinator range 210 to 219, SPEC §4.2). Moved out of 194,
-- which was edited after it was committed; applied migrations are never edited.
-- The contact sheets (3x3 keyframes) the indexer posts with a clip's index,
-- in shot order: sheet i covers shots 9i to 9i+8. Kept for the tagging call's
-- vision input.
ALTER TABLE fos_studio_clips ADD COLUMN IF NOT EXISTS sheet_keys text[] NOT NULL DEFAULT '{}';
