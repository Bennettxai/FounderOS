-- FounderOS M05 Agents and Chat: a run a restart cut off is `interrupted`.
--
-- Runs live on in-memory lanes, so a process that stops loses its queued
-- and running turns. On boot they are marked interrupted (not failed: the
-- model didn't fail), with a system message in the thread and their pending
-- approvals cancelled. M05's P5 work tables move to 184.
ALTER TABLE fos_agent_runs DROP CONSTRAINT IF EXISTS fos_agent_runs_status_check;
ALTER TABLE fos_agent_runs ADD CONSTRAINT fos_agent_runs_status_check
    CHECK (status IN ('queued', 'running', 'waiting_approval', 'done', 'failed', 'cancelled', 'interrupted'));
