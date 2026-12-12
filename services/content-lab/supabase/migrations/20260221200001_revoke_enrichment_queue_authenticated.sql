-- Revoke all access on enrichment_queue from authenticated role.
-- The enrichment_queue is a service-role-only table (cron + edge functions).
-- Authenticated users should never interact with it directly.
REVOKE ALL ON public.enrichment_queue FROM authenticated;
