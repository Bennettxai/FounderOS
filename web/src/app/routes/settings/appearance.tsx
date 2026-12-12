import { createFileRoute } from '@tanstack/react-router';
import { AppearanceTab } from '@/modules/settings/tabs/appearance';

export const Route = createFileRoute('/settings/appearance')({
  component: AppearanceTab,
});
