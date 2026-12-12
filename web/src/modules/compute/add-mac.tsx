import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CodeBlock } from '@/components/ui/code-block';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Muted } from '@/components/ui/typography';
import { addMachine, computeKeys, computerQuery, type MachineResult, type MachineRole } from './api';

/**
 * The preload bridge the desktop app exposes for "This Mac" (M06 §6.4 step
 * 2). In a plain browser it's absent and the tab is hidden.
 */
type FosBridge = { worker?: { installLocal?: (a: { token: string; apiUrl: string }) => Promise<void> } };
function bridge(): FosBridge['worker'] | undefined {
  return (globalThis as { fos?: FosBridge }).fos?.worker;
}

/**
 * Add a Mac (§3.4): a name and what it's for, the token shown once, the
 * install, then the first heartbeat. `defaultRole` is studio_worker when
 * Studio's Register a Mac opens it (/compute?add=mac&role=studio_worker);
 * otherwise General is chosen, and either way the person can change it.
 */
export function AddMacDialog({ open, onOpenChange, defaultRole }: { open: boolean; onOpenChange: (o: boolean) => void; defaultRole?: MachineRole }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<MachineRole | null>(null);
  const role: MachineRole = picked ?? defaultRole ?? 'general';
  const [made, setMade] = useState<MachineResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState<'idle' | 'running' | 'done' | 'failed'>('idle');
  const local = bridge();
  const id = made?.computer.id ?? '';
  // While waiting for the first beat, the compute topic (worker.online) refreshes
  // this; a slow poll covers a missed event.
  const live = useQuery({ ...computerQuery(id), enabled: !!made, refetchInterval: (q) => (q.state.data?.status === 'running' ? false : 5000) });
  const running = live.data?.status === 'running';

  const reset = () => {
    setName('');
    setPicked(null);
    setMade(null);
    setError(null);
    setInstalling('idle');
  };
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await addMachine({ name: name.trim(), platform: 'macos', role });
      setMade(r);
      await qc.invalidateQueries({ queryKey: computeKeys.all });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Adding the Mac failed.');
    } finally {
      setBusy(false);
    }
  };
  const installHere = async () => {
    if (!made || !local?.installLocal) return;
    setInstalling('running');
    try {
      await local.installLocal({ token: made.token, apiUrl: made.install.api_url });
      setInstalling('done');
    } catch {
      setInstalling('failed');
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent data-testid="add-mac">
        <DialogHeader>
          <DialogTitle>Add a Mac</DialogTitle>
          <DialogDescription>Your Mac pulls its work from FounderOS. It never costs FounderOS Compute credits.</DialogDescription>
        </DialogHeader>
        <DialogBody>
          {!made ? (
            <div className="flex flex-col gap-4">
              <Field>
                <FieldLabel>Name</FieldLabel>
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Edit bay Mac" aria-label="Mac name" />
              </Field>
              <FieldSet>
                <FieldLegend>What it's for</FieldLegend>
                <RadioGroup variant="cards" value={role} onValueChange={(v) => setPicked(v as MachineRole)} aria-label="What it's for" data-testid="add-mac-role">
                  <RadioGroupItem value="studio_worker" description="Takes Studio jobs: edits, renders and grades from the queue.">
                    Studio worker
                  </RadioGroupItem>
                  <RadioGroupItem value="general" description="On the registry for you and your team. Studio doesn't send it jobs.">
                    General
                  </RadioGroupItem>
                </RadioGroup>
              </FieldSet>
              <Muted>Re-opening this later doesn't show a token again: rotate it from the Mac's page instead.</Muted>
              {error ? <ErrorLine live>{error}</ErrorLine> : null}
            </div>
          ) : (
            <Tabs defaultValue={local?.installLocal ? 'this' : 'another'}>
              <TabsList>
                {local?.installLocal ? <TabsTrigger value="this">This Mac</TabsTrigger> : null}
                <TabsTrigger value="another">Another Mac</TabsTrigger>
              </TabsList>
              <div className="mt-4 flex flex-col gap-3">
                <Muted>The machine token. You won't see this again.</Muted>
                <CodeBlock code={made.token} language="text" filename="Machine token" wrap />
              </div>
              {local?.installLocal ? (
                <TabsContent value="this" className="mt-4 flex flex-col gap-3">
                  <Button onClick={() => void installHere()} disabled={installing === 'running' || installing === 'done'}>
                    Install on this Mac
                  </Button>
                  {installing !== 'idle' ? (
                    <Progress value={installing === 'running' ? null : 100} tone={installing === 'failed' ? 'err' : 'ok'} label={installing === 'failed' ? "The install didn't finish" : installing === 'done' ? 'Installed' : 'Installing the watcher'} />
                  ) : null}
                </TabsContent>
              ) : null}
              <TabsContent value="another" className="mt-4 flex flex-col gap-3">
                {!made.install.reachable ? (
                  <Alert tone="warn" data-testid="add-mac-loopback">
                    <AlertTitle>Another Mac can't reach this FounderOS yet</AlertTitle>
                    <AlertDescription>FounderOS only listens on this Mac, so another Mac can't reach it yet. SETUP covers opening it to your network with Tailscale.</AlertDescription>
                  </Alert>
                ) : null}
                <Muted>On the other Mac, run this in Terminal. It asks for the token above and keeps it out of your shell history.</Muted>
                <CodeBlock code={made.install.command} language="sh" filename="Terminal" wrap />
              </TabsContent>
              <div className="mt-4 flex items-center gap-2" data-testid="add-mac-wait">
                {running ? (
                  <Badge tone="ok" live>
                    Running
                  </Badge>
                ) : (
                  <>
                    <Spinner />
                    <Muted>Waiting for its first heartbeat</Muted>
                  </>
                )}
              </div>
            </Tabs>
          )}
        </DialogBody>
        <DialogFooter>
          {!made ? (
            <Button onClick={() => void make()} disabled={busy || !name.trim()} data-testid="add-mac-make">
              Make token
            </Button>
          ) : (
            <Button
              variant="outline"
              onClick={() => {
                reset(); // the token is never shown a second time
                onOpenChange(false);
              }}
            >
              Done
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
