-- FounderOS X03: a fresh install is blank (SPEC D12).
--
-- Upstream ships demo and private-business rows that run on a fresh or an
-- existing database. This migration removes exactly those rows, matched on the
-- values the seeds insert, so it never touches anything a user created. It is
-- idempotent: running it again deletes nothing.
--
-- Seeds neutralized here:
--   1. 163_complete_northstar_demo.sql: the fictional "Northstar Growth"
--      cadence (rhythm_entries) and its "After-Meeting Analyzer" agent
--      (workspace_agents), inserted whenever a northstar-growth workspace exists.
--   2. schema.sql: the global built-in delivery template
--      "growth_systems_audit", a private agency's delivery offer.
-- Catalog rows (app_catalog, integration_providers) are structural and stay.

DELETE FROM rhythm_entries r
USING workspaces w
WHERE r.workspace_id = w.id
  AND w.slug = 'northstar-growth'
  AND (r.period, r.kind, r.content) IN (
      ('daily', 'focus', 'Complete the Atlas Roofing access map and confirm system owners before build work begins.'),
      ('daily', 'blocker', 'Atlas Roofing CRM export is still awaiting client approval.'),
      ('daily', 'priority', 'Turn the latest discovery call into reviewed tasks, owners, and due dates.'),
      ('daily', 'note', 'No agent may launch client-facing work without a human approval receipt.'),
      ('weekly', 'focus', 'Move qualified opportunities through the Solutions Pipeline with evidence for every next step.'),
      ('weekly', 'priority', 'Publish the September VSL and route responses into the Northstar qualification workflow.'),
      ('monthly', 'focus', 'Improve delivery capacity without adding disconnected tools or ungoverned automation.')
  );

DELETE FROM workspace_agents a
USING workspaces w
WHERE a.workspace_id = w.id
  AND w.slug = 'northstar-growth'
  AND lower(a.name) = lower('After-Meeting Analyzer')
  AND a.description = 'Turns completed meeting transcripts into proposed workspace tasks with owners, dates, and source evidence for human review.';

DELETE FROM delivery_templates
WHERE workspace_id IS NULL
  AND key = 'growth_systems_audit'
  AND is_builtin = TRUE;
