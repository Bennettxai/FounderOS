-- ============================================================================
-- Remove lovable_key from workspace_secrets CHECK constraint
-- The platform now uses Google Gemini API directly, not Lovable AI Gateway.
-- ============================================================================

-- 1. Rename any existing lovable_key rows to gemini_key
UPDATE public.workspace_secrets
SET key_name = 'gemini_key'
WHERE key_name = 'lovable_key';

-- 2. Update the CHECK constraint: drop lovable_key, add gemini_key
ALTER TABLE public.workspace_secrets
  DROP CONSTRAINT IF EXISTS workspace_secrets_key_name_check;

ALTER TABLE public.workspace_secrets
  ADD CONSTRAINT workspace_secrets_key_name_check
  CHECK (key_name IN ('apify_token', 'ai_gateway_key', 'gemini_key'));
