import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components } from '@/api/schema';
import { SettingsCard } from '@/components/settings';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { reach } from '@/lib/api-error';
import { WORKSPACES_KEY, switchWorkspace } from '@/lib/workspaces';
import { keys, ws } from '../api';
import { useViewerRole } from '../shared';

/**
 * The demo workspace switch (W12 §3.14): Settings, Workspace, in a real
 * workspace, for its owner, when the install allows it
 * (FOS_DEMO_WORKSPACE=allow). The route answers 404 otherwise, and inside
 * the demo workspace itself, so the section is simply absent there.
 */
export type DemoStatus = components['schemas']['DemoStatus'];

const P = '/api/v1/fos/settings/demo' as const;
export const demoKey = [...keys.all, 'demo'] as const;

async function fetchDemo(): Promise<DemoStatus | null> {
  const { data, response } = await reach(() => api.GET(P, { params: { header: ws() } }));
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok || !data) throw new Error(`Loading the demo workspace failed (HTTP ${response.status}).`);
  return data;
}

async function putDemo(on: boolean): Promise<DemoStatus> {
  const { data, response } = await reach(() => api.PUT(P, { params: { header: ws() }, body: { on } }));
  if (!response.ok || !data)
    throw new Error(response.status === 409 ? 'It is still being set up or removed. Try again in a moment.' : `That didn't work (HTTP ${response.status}).`);
  return data;
}

async function regenerateDemo(): Promise<DemoStatus> {
  const { data, response } = await reach(() => api.POST(`${P}/regenerate`, { params: { header: ws() } }));
  if (!response.ok || !data)
    throw new Error(response.status === 409 ? 'It is still being set up or removed. Try again in a moment.' : `That didn't work (HTTP ${response.status}).`);
  return data;
}

const LINE = 'A separate workspace filled with a realistic business, for filming and client demos. It can’t send, post, spend or reach real accounts.';

const busy = (s?: DemoStatus | null) => s?.state === 'generating' || s?.state === 'tearing_down';

export function DemoSection() {
  const { role } = useViewerRole();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: demoKey,
    queryFn: fetchDemo,
    enabled: role === 'owner',
    refetchInterval: (query) => (busy(query.state.data) ? 1000 : false),
  });
  const [confirm, setConfirm] = React.useState<'off' | 'regenerate' | null>(null);
  const prev = React.useRef<string | undefined>(undefined);
  const state = q.data?.state;
  React.useEffect(() => {
    if (prev.current && prev.current !== state && (state === 'ready' || state === 'off')) {
      void qc.invalidateQueries({ queryKey: WORKSPACES_KEY });
      if (state === 'ready') toast.success(`${q.data?.workspace?.name ?? 'The workspace'} is ready.`);
    }
    prev.current = state;
  }, [state, qc, q.data?.workspace?.name]);

  const apply = (s: DemoStatus) => qc.setQueryData(demoKey, s);
  const toggle = useMutation({
    mutationFn: putDemo,
    onSuccess: apply,
    onError: (e: Error) => toast.error(e.message),
  });
  const regen = useMutation({
    mutationFn: regenerateDemo,
    onSuccess: apply,
    onError: (e: Error) => toast.error(e.message),
  });

  if (role !== 'owner' || q.isPending || !q.data || !q.data.available) return null;
  const s = q.data;
  const on = s.state !== 'off';
  const working = busy(s) || toggle.isPending || regen.isPending;

  return (
    <div data-testid="settings-demo">
      <SettingsCard title="Demo workspace" description={LINE}>
        <Field orientation="horizontal">
          <FieldLabel htmlFor="demo-switch">Demo workspace</FieldLabel>
          <Switch
            id="demo-switch"
            data-testid="demo-switch"
            checked={on}
            disabled={working}
            disabledReason={working ? 'Wait for it to finish.' : undefined}
            onCheckedChange={(next: boolean) => (next ? toggle.mutate(true) : setConfirm('off'))}
          />
        </Field>
        {!on && <Muted>Turn it on to make the workspace. It takes a minute or two.</Muted>}

        {busy(s) && (
          <div className="flex flex-col gap-2" data-testid="demo-progress">
            <Progress
              value={s.state === 'tearing_down' ? null : s.progress}
              live
              label={s.state === 'tearing_down' ? 'Removing it' : (s.step ?? 'Setting it up')}
              showValue={s.state !== 'tearing_down'}
            />
          </div>
        )}

        {s.state === 'failed' && <ErrorLine>{s.error ?? 'Setting it up stopped. Turn it off and on again.'}</ErrorLine>}

        {s.state === 'ready' && s.workspace && (
          <div className="flex flex-wrap items-center gap-3" data-testid="demo-ready">
            <div className="flex min-w-0 flex-col">
              <span className="text-g-text font-medium">{s.workspace.name}</span>
              {s.as_of && <Muted>World date {s.as_of}</Muted>}
            </div>
            <Badge tone="ok">Ready</Badge>
            <div className="ml-auto flex gap-2">
              <Button variant="secondary" onClick={() => setConfirm('regenerate')} disabled={working} data-testid="demo-regenerate">
                Regenerate
              </Button>
              <Button onClick={() => void switchWorkspace(qc, s.workspace!.id)} data-testid="demo-open">
                Open
              </Button>
            </div>
          </div>
        )}

        <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)} tone="danger">
          <AlertDialogContent data-testid="demo-confirm">
            <AlertDialogHeader>
              <AlertDialogTitle>{confirm === 'off' ? 'Turn off the demo workspace?' : 'Regenerate the demo workspace?'}</AlertDialogTitle>
              <AlertDialogDescription>
                {confirm === 'off'
                  ? 'This deletes the demo workspace and everything in it. Real workspaces are not touched.'
                  : 'This replaces the demo workspace with a fresh one. Real workspaces are not touched.'}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                data-testid="demo-confirm-action"
                onAction={async () => {
                  if (confirm === 'off') await toggle.mutateAsync(false);
                  else await regen.mutateAsync();
                }}
              >
                {confirm === 'off' ? 'Turn off and delete' : 'Regenerate'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SettingsCard>
    </div>
  );
}
