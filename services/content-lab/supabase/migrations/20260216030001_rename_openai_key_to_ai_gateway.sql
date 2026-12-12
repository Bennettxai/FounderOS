-- ============================================================================
-- Rename openai_key → ai_gateway_key in workspace_secrets
-- The platform uses Google Gemini via Lovable AI Gateway, NOT OpenAI.
-- This cleans up the misleading legacy naming.
-- ============================================================================

-- 1. Rename existing rows
UPDATE public.workspace_secrets
SET key_name = 'ai_gateway_key'
WHERE key_name = 'openai_key';

-- 2. Update the CHECK constraint to use the new name
ALTER TABLE public.workspace_secrets
  DROP CONSTRAINT IF EXISTS workspace_secrets_key_name_check;

ALTER TABLE public.workspace_secrets
  ADD CONSTRAINT workspace_secrets_key_name_check
  CHECK (key_name IN ('apify_token', 'ai_gateway_key', 'lovable_key'));
