-- Clean up orphan signals from failed add-signal attempts
DELETE FROM public.signals s
WHERE NOT EXISTS (
  SELECT 1 FROM public.creators c WHERE c.id = s.id
);
