-- FounderOS 2.1 W09-37 (spec/v2/workstreams/W09-studio.md §6.1, 249).
-- Assets keep their license claim, where they came from, their media details,
-- a preview, the rule that banned them and a processing state; where each
-- asset was used is its own table (research 02 §3.5).

ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS license text CHECK (license IS NULL OR length(license) <= 300);
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS source text CHECK (source IS NULL OR source IN ('drop', 'note', 'import'));
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS source_url text CHECK (source_url IS NULL OR length(source_url) <= 500);
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS md5 char(32) CHECK (md5 IS NULL OR md5 ~ '^[0-9a-f]{32}$');
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS duration_s numeric CHECK (duration_s IS NULL OR duration_s >= 0);
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS width integer CHECK (width IS NULL OR width > 0);
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS height integer CHECK (height IS NULL OR height > 0);
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS alpha boolean;
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS blend text CHECK (blend IS NULL OR length(blend) <= 40);
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS preview_key text;
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS ban_rule_id uuid;
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'active' CHECK (state IN ('processing', 'active', 'failed'));
ALTER TABLE fos_studio_assets ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_fos_studio_assets_md5 ON fos_studio_assets (workspace_id, md5);
DROP TRIGGER IF EXISTS fos_studio_assets_touch ON fos_studio_assets;
CREATE TRIGGER fos_studio_assets_touch BEFORE UPDATE ON fos_studio_assets
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();

CREATE TABLE IF NOT EXISTS fos_studio_asset_uses (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    asset_id      uuid NOT NULL REFERENCES fos_studio_assets(id) ON DELETE CASCADE,
    edit_id       uuid NOT NULL REFERENCES fos_studio_edits(id) ON DELETE CASCADE,
    used_at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (asset_id, edit_id)
);
CREATE INDEX IF NOT EXISTS idx_fos_studio_asset_uses ON fos_studio_asset_uses (workspace_id, edit_id);
SELECT fos_apply_tenancy('fos_studio_asset_uses');
