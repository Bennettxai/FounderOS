import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/**
 * Move to cloud and Pull to local (T-38, T §3.10, Q-T-9). Neither moves a
 * process: Move to cloud continues the work on a cloud machine at the pushed
 * branch (with unpushed commits it shows the count and the exact push line
 * and stops), and Pull to local checks the cloud workspace's branch out on
 * this Mac. The page does the calls; these dialogs say what will happen.
 */

export type MoveState = { step: 'confirm' } | { step: 'working' } | { step: 'unpushed'; commits: number; push: string } | { step: 'error'; message: string };

export function MoveToCloudDialog({
  open,
  onOpenChange,
  machine,
  branch,
  state,
  onMove,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  machine: string;
  branch: string | null;
  state: MoveState;
  onMove: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" data-slot="move-to-cloud">
        <DialogHeader>
          <DialogTitle>Move to cloud</DialogTitle>
          <DialogDescription>
            Continues this work on {machine}
            {branch ? ` at ${branch}` : ''}. The program running here isn't moved; this terminal keeps running on this Mac until you close it.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-2 text-body">
          {state.step === 'unpushed' ? (
            <>
              <p data-slot="unpushed" className="text-g-ink">
                {state.commits} commit
                {state.commits === 1 ? " isn't" : "s aren't"} pushed yet, so the cloud machine can't get them. Push first, then move again:
              </p>
              <code data-slot="push-line" className="rounded-nested glass-well px-3 py-2 font-mono text-g-ink">
                {state.push}
              </code>
            </>
          ) : null}
          {state.step === 'error' ? (
            <p role="alert" className="text-g-ink">
              {state.message}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
          <Button onClick={onMove} disabled={state.step === 'working'}>
            {state.step === 'unpushed' ? 'Check again' : 'Move to cloud'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PullToLocalDialog({
  open,
  onOpenChange,
  branch,
  error,
  working,
  onPull,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  branch: string;
  error: string | null;
  working: boolean;
  onPull: (into: 'worktree' | 'checkout') => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" data-slot="pull-to-local">
        <DialogHeader>
          <DialogTitle>Pull to local</DialogTitle>
          <DialogDescription>Fetches {branch} and checks it out on this Mac, then opens a terminal there. The cloud terminal keeps running.</DialogDescription>
        </DialogHeader>
        <DialogBody className="text-body">
          {error ? (
            <p role="alert" className="text-g-ink">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
          <Button variant="outline" disabled={working} onClick={() => onPull('checkout')}>
            In the project's checkout
          </Button>
          <Button disabled={working} onClick={() => onPull('worktree')}>
            In a new worktree
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
