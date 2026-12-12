import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronsUpDown, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/toast';
import { switchWorkspace, type Workspace } from '@/lib/workspaces';
import { CreateWorkspaceDialog } from './create-workspace';

/** The top bar's workspace switcher: the current workspace, the others, and Create workspace. */
export function WorkspaceSwitcher({ current, workspaces }: { current: Workspace | null; workspaces: Workspace[] }) {
  const queryClient = useQueryClient();
  const [creating, setCreating] = React.useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" data-testid="workspace-switcher" aria-label={current ? `Workspace: ${current.name}. Switch workspace` : 'No workspace. Create one'} />}>
          <span className="max-w-[220px] truncate">{current?.name ?? 'No workspace'}</span>
          <ChevronsUpDown className="size-3.5 text-g-muted" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-64">
          {workspaces.length ? (
            <DropdownMenuGroup>
              <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={current?.id ?? ''}
                onValueChange={(id) => {
                  switchWorkspace(queryClient, String(id)).catch((err: unknown) =>
                    toast.error('Switching workspace failed', { description: err instanceof Error ? err.message : String(err) }),
                  );
                }}
              >
                {workspaces.map((w) => (
                  <DropdownMenuRadioItem key={w.id} value={w.id}>
                    <span className="truncate">{w.name}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          ) : null}
          {workspaces.length ? <DropdownMenuSeparator /> : null}
          <DropdownMenuItem onClick={() => setCreating(true)}>
            <Plus /> Create workspace
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CreateWorkspaceDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
