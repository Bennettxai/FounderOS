import { createFileRoute } from '@tanstack/react-router';
import { SkillImportScreen } from '@/modules/skills/import';

/** `/skills/import` (M08 §3.5): a folder of SKILL.md files, dry run first. */
export const Route = createFileRoute('/skills/import')({
  staticData: { connections: [] },
  component: SkillImportScreen,
});
