-- FounderOS 2.2 S (spec/v3/workstreams/S-security.md §9, items S-H-14 and
-- later S-I/S-SH events): the security event log (migration 221) gains six
-- actions for local agent harnesses, the importer and share reach.
--
--   harness.launch         a harness started on this Mac (S §3 H11)
--   harness.refused        a harness launch refused (guest, bypass flag,
--                          cwd, binary, operator, FOS_HARNESSES off)
--   harness.pin_confirmed  the owner confirmed a harness binary's realpath
--                          (fos_harness_pins, migration 351)
--   import.run             an "Import from other tools" commit
--   import.refused         an import refused (not operator, secret shape)
--   share.reach_refused    a share request refused by FOS_SHARE_REACH (M, P4)
--
-- Nothing else changes: the rows stay append-only (the trigger and grants of
-- 221 are untouched), detail is still redacted by the writer and capped at
-- 4 KB. A harness event's detail never holds the prompt, the env or the
-- argv (security.HarnessEvent builds it from named fields only).

ALTER TABLE fos_security_events DROP CONSTRAINT IF EXISTS fos_security_events_action_check;
ALTER TABLE fos_security_events ADD CONSTRAINT fos_security_events_action_check CHECK (action IN (
    'sign_in', 'sign_in_failed', 'mfa_challenge_failed', 'mfa_enrolled',
    'mfa_removed', 'mfa_recovery_codes_created', 'mfa_recovery_code_used',
    'reauth', 'reauth_failed', 'password_reset', 'role_changed',
    'key_created', 'key_replaced', 'key_deleted',
    'approval_approved', 'approval_rejected', 'export', 'demo_egress_refused',
    'harness.launch', 'harness.refused', 'harness.pin_confirmed',
    'import.run', 'import.refused', 'share.reach_refused'));
