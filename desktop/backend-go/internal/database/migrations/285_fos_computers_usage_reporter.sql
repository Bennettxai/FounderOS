-- FounderOS 2.1 CR11 (spec/v2/SPEC.md §12; W04-10): the usage_reporter
-- machine role. A reporter is a Mac that pushes its token burn to Usage and
-- does nothing else: its fosw_ token reaches /fos-worker/usage/* only
-- (platform.NarrowMachineRoles), it never claims Studio jobs or opens a
-- terminal, and Compute's lists leave it out. Usage's Sources sheet mints,
-- lists and revokes it. No new table, so no new RLS or tenancy seed: the
-- rows stay in fos_computers under its forced RLS.

ALTER TABLE fos_computers DROP CONSTRAINT IF EXISTS fos_computers_role_check;
ALTER TABLE fos_computers ADD CONSTRAINT fos_computers_role_check
    CHECK (role IN ('general', 'studio_worker', 'usage_reporter'));
