-- FounderOS 2.1 W09-21 (spec/v2/workstreams/W09-studio.md §6.1, 253).
-- Which machine a worker is, for its picture on the Queue (research 01 §6:
-- "the machine shows as its picture on the card"). Cloud workers are cloud;
-- a Mac stays null (a generic Mac) until its owner picks the model.

ALTER TABLE fos_studio_workers ADD COLUMN IF NOT EXISTS device text
    CHECK (device IS NULL OR device IN ('macbook', 'imac', 'mac_mini', 'mac_studio', 'mac_pro', 'cloud'));
UPDATE fos_studio_workers SET device = 'cloud' WHERE kind = 'cloud' AND device IS NULL;
