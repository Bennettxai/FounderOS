import { createFileRoute } from '@tanstack/react-router';
import { TerminalsPage } from '@/modules/terminals/page/terminals-page';

/** /terminals (T §3.5): the Terminals page on this Mac's default workspace. */
export const Route = createFileRoute('/terminals/')({
  // Cloud panes run on MIOSA; without it the page says so with a Set up link.
  staticData: { connections: ['miosa'] },
  component: () => <TerminalsPage />,
});
