import { Outlet, createFileRoute, useMatch } from '@tanstack/react-router';
import { z } from 'zod';
import { useWorkspaceId } from '@/api/workspace';
import { WorkPage } from '@/modules/work/work-page';

/**
 * /work (C §3.11, C-65): always Work, the canvas. `/` and FOS_LANDING are
 * P's (CR42). ?view= is the personal render mode (space, grid, focus, chat).
 */
const searchSchema = z.object({
  view: z.enum(['grid', 'focus', 'chat']).optional().catch(undefined),
});

export const Route = createFileRoute('/work')({
  validateSearch: searchSchema,
  staticData: { connections: ['miosa'] },
  component: WorkRoute,
});

function WorkRoute() {
  const child = useMatch({ from: '/work/$spaceId', shouldThrow: false });
  const workspace = useWorkspaceId();
  return child ? <Outlet /> : <WorkPage key={workspace} />;
}
