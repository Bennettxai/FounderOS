-- FounderOS 2.1 W09-36 (spec/v2/workstreams/W09-studio.md §6.1, 248).
-- Training sources keep their trims, content hash, the version that added
-- them and their analysis files. An upload source may arrive with only a
-- storage key (an imported file has no upload row), and a source can be
-- analysed (research 02 §3.3).

ALTER TABLE fos_studio_style_sources ADD COLUMN IF NOT EXISTS in_s numeric CHECK (in_s IS NULL OR in_s >= 0);
ALTER TABLE fos_studio_style_sources ADD COLUMN IF NOT EXISTS out_s numeric CHECK (out_s IS NULL OR out_s >= 0);
ALTER TABLE fos_studio_style_sources ADD COLUMN IF NOT EXISTS sha256 char(64) CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$');
ALTER TABLE fos_studio_style_sources ADD COLUMN IF NOT EXISTS version_added integer CHECK (version_added IS NULL OR version_added >= 0);
ALTER TABLE fos_studio_style_sources ADD COLUMN IF NOT EXISTS analysis jsonb;

ALTER TABLE fos_studio_style_sources DROP CONSTRAINT IF EXISTS fos_studio_style_sources_trim_check;
ALTER TABLE fos_studio_style_sources ADD CONSTRAINT fos_studio_style_sources_trim_check
    CHECK (in_s IS NULL OR out_s IS NULL OR out_s > in_s);

ALTER TABLE fos_studio_style_sources DROP CONSTRAINT IF EXISTS fos_studio_style_sources_check;
ALTER TABLE fos_studio_style_sources ADD CONSTRAINT fos_studio_style_sources_check
    CHECK ((kind = 'link' AND url IS NOT NULL) OR (kind = 'edit' AND edit_id IS NOT NULL)
        OR (kind = 'upload' AND (upload_id IS NOT NULL OR storage_key IS NOT NULL)));

ALTER TABLE fos_studio_style_sources DROP CONSTRAINT IF EXISTS fos_studio_style_sources_state_check;
ALTER TABLE fos_studio_style_sources ADD CONSTRAINT fos_studio_style_sources_state_check
    CHECK (state IN ('waiting', 'uploading', 'fetching', 'fetched', 'analysed', 'failed'));
