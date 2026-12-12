-- FounderOS 2.2 C fix (spec/v3/workstreams/C-canvas.md §6; coordinator, after
-- M-03): K1's 8 KB props cap is on compact JSON text, which M's
-- canvassync validator enforces exactly before every write. 300 checked
-- pg_column_size (the jsonb's stored, possibly compressed size), which isn't
-- the contract's measure. The column check is now a backstop on the text
-- form: jsonb::text adds a space after each colon and comma, so it allows
-- twice the cap and never refuses props the validator accepted.
ALTER TABLE fos_canvas_windows DROP CONSTRAINT IF EXISTS fos_canvas_windows_props_check;
ALTER TABLE fos_canvas_windows ADD CONSTRAINT fos_canvas_windows_props_check
    CHECK (jsonb_typeof(props) = 'object' AND octet_length(props::text) <= 16384);
