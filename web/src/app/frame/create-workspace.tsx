import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Building2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldError, FieldLabel, Form } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Page, PageBody } from '@/components/ui/page';
import { toast } from '@/components/ui/toast';
import { createWorkspace, type Workspace } from '@/lib/workspaces';

/** Name a new workspace (upstream `POST /api/v1/workspaces`); it becomes the current one. */
export function CreateWorkspaceForm({ onCreated, submitLabel = 'Create workspace' }: { onCreated?: (w: Workspace) => void; submitLabel?: string }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <Form
      data-testid="create-workspace-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget as HTMLFormElement).get('name') ?? '').trim();
        if (!name) return;
        setError(null);
        setBusy(true);
        try {
          const w = await createWorkspace(queryClient, name);
          toast.success(`${w.name} is ready`);
          onCreated?.(w);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field name="name">
        <FieldLabel>Workspace name</FieldLabel>
        <Input name="name" required maxLength={100} autoComplete="organization" />
        <FieldError match="valueMissing">Name the workspace.</FieldError>
      </Field>
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
      <Button type="submit" variant="primary" busy={busy}>
        {submitLabel}
      </Button>
    </Form>
  );
}

export function CreateWorkspaceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Create a workspace</DialogTitle>
          <DialogDescription>You become its owner. Its data is kept apart from your other workspaces.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <CreateWorkspaceForm onCreated={() => onOpenChange(false)} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The screen for a signed-in user with no workspace: the create-a-workspace
 * path. Once it exists the route reloads, so the first-run check can send the
 * new owner to /welcome.
 */
export function FirstWorkspace() {
  const router = useRouter();
  return (
    <Page data-testid="first-workspace">
      <PageBody>
        <Card>
          <Empty>
            <EmptyHeader>
              <EmptyMedia>
                <Building2 />
              </EmptyMedia>
              <EmptyTitle>Create your first workspace</EmptyTitle>
              <EmptyDescription>Everything in FounderOS lives in a workspace, and you don't belong to one yet.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <CreateWorkspaceForm onCreated={() => void router.invalidate()} />
            </EmptyContent>
          </Empty>
        </Card>
      </PageBody>
    </Page>
  );
}
