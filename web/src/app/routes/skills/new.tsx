import { createFileRoute } from '@tanstack/react-router';
import { SkillBuilderScreen } from '@/modules/skills/builder';

/** `/skills/new` (M08 §3.4): propose, then create. */
export const Route = createFileRoute('/skills/new')({
  staticData: { connections: [] },
  component: SkillBuilderScreen,
});
