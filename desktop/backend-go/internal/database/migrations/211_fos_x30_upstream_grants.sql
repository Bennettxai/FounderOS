-- FounderOS X30 security pass (coordinator range 210 to 219, SPEC §4.2).
-- fos_app could read the whole upstream workspaces row, including settings,
-- where upstream keeps each workspace's OptimalEngine base_url and api_key
-- (handlers/optimal_proxy.go). No FounderOS query reads settings, so fos_app
-- now gets every column that exists today except that one. A column upstream
-- adds later stays hidden from fos_app until a migration grants it.
DO $$
DECLARE
    cols text;
BEGIN
    SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO cols
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'workspaces' AND column_name <> 'settings';
    REVOKE SELECT ON workspaces FROM fos_app;
    EXECUTE format('GRANT SELECT (%s) ON workspaces TO fos_app', cols);
END $$;
