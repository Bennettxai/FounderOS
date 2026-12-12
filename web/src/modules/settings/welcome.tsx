import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { sse } from '@/api/stream';
import { apiError, reach } from '@/lib/api-error';
import { pendingRequest } from '@/lib/pending-api';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import { Muted, P } from '@/components/ui/typography';
import { ErrorState } from '@/app/errors';
import {
  SCAN_STREAM_PATH,
  completeOnboarding,
  confirmProfile,
  createDepartment,
  departmentsQuery,
  isConfirmRequired,
  keys,
  onboardingQuery,
  onboardingStep,
  profileQuery,
  putProfile,
  setupQuery,
  startScan,
  type BusinessProfile,
  type Onboarding,
} from './api';
import { DEPARTMENT_COLOURS, ONBOARDING_STEPS, RAIL_LABEL, browserTimezone, railState, type OnboardingStep } from './model';
import { SetupLink, useViewerRole } from './shared';
import { BusinessProfileFields } from './tabs/workspace';
import { NewInviteDialog } from './tabs/people';

type Step = Exclude<OnboardingStep, 'done'>;

/** /welcome (§3.9): the first-run walk-through, one card per step and the step rail. */
export function Welcome({ again = false }: { again?: boolean }) {
  const q = useQuery(onboardingQuery);
  const { role } = useViewerRole();
  const [view, setView] = React.useState<OnboardingStep | null>(null);
  if (q.isPending) return <WelcomeFrame rail={null}><Skeleton lines={6} /></WelcomeFrame>;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const ob = q.data;
  const shown: OnboardingStep = view ?? (again && ob.step === 'done' ? 'profile' : ob.step);
  const rail = (
    <ItemGroup data-testid="step-rail">
      {ONBOARDING_STEPS.map((s) => {
        const st = railState(s.id, ob.step, ob.skipped);
        return (
          <Item key={s.id} size="sm" selected={s.id === shown} data-step={s.id} data-state={st} onClick={st === 'done' || s.id === ob.step || ob.step === 'done' ? () => setView(s.id) : undefined}>
            <ItemContent>
              <ItemTitle>{s.label}</ItemTitle>
            </ItemContent>
            <ItemActions>
              <Badge tone={st === 'done' ? 'ok' : st === 'current' ? 'accent' : 'neutral'}>{RAIL_LABEL[st]}</Badge>
            </ItemActions>
          </Item>
        );
      })}
    </ItemGroup>
  );
  if (role && role !== 'owner') {
    return (
      <WelcomeFrame rail={rail}>
        <Card>
          <CardHeader>
            <CardTitle>The owner runs onboarding</CardTitle>
            <CardDescription>Ask the workspace owner to finish it, or carry on to Home.</CardDescription>
          </CardHeader>
          <CardFooter>
            <Button render={<Link to="/" />}>Go to Home</Button>
          </CardFooter>
        </Card>
      </WelcomeFrame>
    );
  }
  return (
    <WelcomeFrame rail={rail}>
      <StepCard step={shown} ob={ob} onMoved={() => setView(null)} />
    </WelcomeFrame>
  );
}

function WelcomeFrame({ rail, children }: { rail: React.ReactNode; children: React.ReactNode }) {
  return (
    <Page layout="split" data-module="welcome">
      <PageHeader title="Welcome to FounderOS" caption="Set up the workspace in a few steps. You can skip any of them and come back from Settings." />
      <PageBody layout="split">
        <div className="min-w-[220px]">{rail}</div>
        <div className="flex min-w-0 flex-1 flex-col gap-4">{children}</div>
      </PageBody>
    </Page>
  );
}

/** Finish (or skip) a step and refresh onboarding. */
function useAdvance(onMoved: () => void) {
  const qc = useQueryClient();
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: keys.all });
      onMoved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return { error, busy, run, setError };
}

function StepCard({ step, ob, onMoved }: { step: OnboardingStep; ob: Onboarding; onMoved: () => void }) {
  switch (step) {
    case 'workspace':
      return <WorkspaceStep onMoved={onMoved} />;
    case 'profile':
      return <ProfileStep ob={ob} onMoved={onMoved} />;
    case 'departments':
      return <DepartmentsStep onMoved={onMoved} />;
    case 'connections':
      return <ConnectionsStep onMoved={onMoved} />;
    case 'team':
      return <TeamStep onMoved={onMoved} />;
    default:
      return <DoneStep />;
  }
}

function StepFooter({ step, busy, onNext, nextLabel = 'Continue', skippable = true, onMoved }: { step: Step; busy: boolean; onNext: () => void; nextLabel?: string; skippable?: boolean; onMoved: () => void }) {
  const skip = useAdvance(onMoved);
  return (
    <CardFooter className="flex flex-wrap items-center gap-2">
      <Button variant="primary" busy={busy} onClick={onNext}>
        {nextLabel}
      </Button>
      {skippable ? (
        <Button variant="ghost" busy={skip.busy} onClick={() => void skip.run(() => onboardingStep(step, true))}>
          Skip for now
        </Button>
      ) : null}
      {skip.error ? <ErrorLine live>{skip.error}</ErrorLine> : null}
    </CardFooter>
  );
}

function WorkspaceStep({ onMoved }: { onMoved: () => void }) {
  const profile = useQuery(profileQuery);
  const [name, setName] = React.useState<string | null>(null);
  const [tz] = React.useState(browserTimezone);
  const a = useAdvance(onMoved);
  const value = name ?? profile.data?.name ?? '';
  return (
    <Card data-testid="step-workspace">
      <CardHeader>
        <CardTitle>Name the workspace</CardTitle>
        <CardDescription>The business this workspace runs. You can change it later in Settings.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <Field>
          <FieldLabel required>Workspace name</FieldLabel>
          <Input value={value} onChange={(e) => setName(e.target.value)} aria-label="Workspace name" />
        </Field>
        <Field>
          <FieldLabel>Timezone</FieldLabel>
          <Input value={profile.data?.timezone ?? tz} readOnly aria-label="Timezone" />
        </Field>
        {a.error ? <ErrorLine live>{a.error}</ErrorLine> : null}
      </CardContent>
      <StepFooter
        step="workspace"
        skippable={false}
        busy={a.busy}
        onMoved={onMoved}
        onNext={() =>
          void a.run(async () => {
            if (!value.trim()) throw new Error('The workspace needs a name.');
            await putProfile({ name: value.trim(), timezone: profile.data?.timezone ?? tz });
            await onboardingStep('workspace');
          })
        }
      />
    </Card>
  );
}

type ScanLine = { text: string };

function ProfileStep({ ob, onMoved }: { ob: Onboarding; onMoved: () => void }) {
  const qc = useQueryClient();
  const a = useAdvance(onMoved);
  const [estimate, setEstimate] = React.useState<string | null>(null);
  const [lines, setLines] = React.useState<ScanLine[]>([]);
  const [failed, setFailed] = React.useState<string | null>(null);
  const [manual, setManual] = React.useState(false);
  const [edited, setDraft] = React.useState<BusinessProfile | null>(null);
  const draft = edited ?? ob.profile_draft ?? null;
  const running = ob.scan_state === 'running';
  React.useEffect(() => {
    if (!running) return;
    const h = sse(
      SCAN_STREAM_PATH,
      (msg) => {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(msg.data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (msg.event === 'scan.progress') {
          const text = typeof data.phase === 'string' ? data.phase : `Read ${String(data.read)} emails`;
          setLines((l) => [...l, { text }]);
        } else if (msg.event === 'scan.profile_ready' || msg.event === 'scan.failed') {
          if (msg.event === 'scan.failed') setFailed(typeof data.message === 'string' ? data.message : 'The scan failed.');
          h.close();
          void qc.invalidateQueries({ queryKey: keys.onboarding });
        }
      },
      { events: ['scan.progress', 'scan.profile_ready', 'scan.failed'] },
    );
    return h.close;
  }, [running, qc]);
  const ready = ob.needs.gmail && ob.needs.llm;
  const error = failed ?? (ob.scan_state === 'failed' ? ob.scan_error : null);
  const editing = draft ?? (manual ? { summary: '', industry: '', offers: [], audience: '', tools_detected: [], suggested_departments: [], confidence: 'low' as const } : null);
  return (
    <Card data-testid="step-profile">
      <CardHeader>
        <CardTitle>Learn the business</CardTitle>
        <CardDescription>A short profile agents use. Build it from your Gmail, or write it by hand. Nothing is saved until you confirm.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!ready && !editing ? (
          <Alert tone="neutral">
            <AlertTitle>Not set up</AlertTitle>
            <AlertDescription>Building the profile needs Gmail and a model key.</AlertDescription>
            <div className="mt-2 flex flex-wrap gap-2">
              {!ob.needs.gmail ? <SetupLink slug="gmail" label="Set up Gmail" /> : null}
              {!ob.needs.llm ? <SetupLink slug="llm" label="Set up the model" /> : null}
            </div>
          </Alert>
        ) : null}
        {ready && !editing && !running ? (
          <div className="flex flex-col gap-2">
            {estimate ? (
              <Alert tone="accent">
                <AlertTitle>Before it runs</AlertTitle>
                <AlertDescription>{estimate}</AlertDescription>
              </Alert>
            ) : null}
            <div>
              <Button
                variant="primary"
                busy={a.busy}
                onClick={() =>
                  void a.run(async () => {
                    if (!estimate) {
                      try {
                        await startScan(false);
                      } catch (err) {
                        if (isConfirmRequired(err)) {
                          setEstimate(err.message);
                          return;
                        }
                        throw err;
                      }
                    }
                    setLines([]);
                    setFailed(null);
                    await startScan(true, crypto.randomUUID());
                  })
                }
              >
                {estimate ? 'Run the scan' : 'Build my profile from Gmail'}
              </Button>
            </div>
          </div>
        ) : null}
        {running ? (
          <div className="flex flex-col gap-1" data-testid="scan-progress">
            <span className="inline-flex items-center gap-2">
              <Spinner /> Building your profile
            </span>
            {lines.map((l, i) => (
              <Muted key={i}>{l.text}</Muted>
            ))}
          </div>
        ) : null}
        {error && !editing ? (
          <ErrorLine live action={<Button size="sm" variant="ghost" onClick={() => setManual(true)}>Write it by hand</Button>}>
            {error}
          </ErrorLine>
        ) : null}
        {editing ? (
          <div className="flex flex-col gap-4" data-testid="profile-draft">
            {draft ? <Muted>Drafted from your Gmail. Edit anything, then confirm.</Muted> : null}
            <BusinessProfileFields value={editing} onChange={setDraft} />
          </div>
        ) : !running ? (
          <div>
            <Button variant="ghost" onClick={() => setManual(true)}>
              Write it by hand
            </Button>
          </div>
        ) : null}
        {a.error ? <ErrorLine live>{a.error}</ErrorLine> : null}
      </CardContent>
      <StepFooter
        step="profile"
        busy={a.busy}
        onMoved={onMoved}
        nextLabel={editing ? 'Confirm profile' : 'Continue'}
        onNext={() =>
          void a.run(async () => {
            if (editing) await confirmProfile(editing);
            await onboardingStep('profile', !editing);
          })
        }
      />
    </Card>
  );
}

function DepartmentsStep({ onMoved }: { onMoved: () => void }) {
  const qc = useQueryClient();
  const depts = useQuery(departmentsQuery);
  const profile = useQuery(profileQuery);
  const [name, setName] = React.useState('');
  const a = useAdvance(onMoved);
  const add = useAdvance(() => {});
  const have = new Set((depts.data ?? []).map((d) => d.name.toLowerCase()));
  const fromGmail = profile.data?.profile_source === 'gmail';
  const suggestions = (profile.data?.business_profile?.suggested_departments ?? []).filter((s) => !have.has(s.toLowerCase())).slice(0, 8);
  const create = (n: string) =>
    add.run(async () => {
      await createDepartment({ name: n, colour_token: DEPARTMENT_COLOURS[(depts.data?.length ?? 0) % DEPARTMENT_COLOURS.length]! });
      await qc.invalidateQueries({ queryKey: keys.departments });
      setName('');
    });
  return (
    <Card data-testid="step-departments">
      <CardHeader>
        <CardTitle>Departments</CardTitle>
        <CardDescription>Name the parts of the business agents and people work in. Nothing is made until you add it.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) void create(name.trim());
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Sales, Support, Content..." aria-label="Department name" />
          <Button type="submit" busy={add.busy}>
            Add
          </Button>
        </form>
        {suggestions.length ? (
          <div className="flex flex-col gap-2" data-testid="department-suggestions">
            <Muted>{fromGmail ? 'Suggested from your Gmail profile' : 'Suggested from your profile'}</Muted>
            <div className="flex flex-wrap gap-2">
              {suggestions.map((s) => (
                <Button key={s} size="sm" variant="outline" onClick={() => void create(s)}>
                  {s}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        {depts.data?.length ? (
          <ItemGroup divided>
            {depts.data.map((d) => (
              <Item key={d.id} size="sm">
                <ItemContent>
                  <ItemTitle>{d.name}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Badge tone="ok">Added</Badge>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        ) : (
          <Muted>No departments yet.</Muted>
        )}
        {add.error ? <ErrorLine live>{add.error}</ErrorLine> : null}
        {a.error ? <ErrorLine live>{a.error}</ErrorLine> : null}
      </CardContent>
      <StepFooter step="departments" busy={a.busy} onMoved={onMoved} onNext={() => void a.run(() => onboardingStep('departments', !(depts.data?.length ?? 0)))} />
    </Card>
  );
}

const STEP_CONNECTIONS = [
  { slug: 'llm', name: 'Model', detail: 'The model agents and the profile use.' },
  { slug: 'optimalengine', name: 'OptimalEngine', detail: 'The brain: memory and knowledge.' },
  { slug: 'miosa', name: 'MIOSA', detail: 'Cloud computers for agents.' },
] as const;

const STATE_LABEL: Record<string, string> = { live: 'Live', key_saved: 'Key saved', error: 'Error', not_set_up: 'Not set up' };

/** Connection states from M10's list, when it answers. Unknown is shown as unknown, never guessed. */
function useConnectionStates() {
  return useQuery({
    queryKey: ['connections', 'onboarding'],
    queryFn: async () => {
      const res = await reach(() => pendingRequest('GET', '/api/v1/fos/connections'));
      if (res.status === 404) return null;
      if (res.status < 200 || res.status >= 300) throw apiError(res.status, res.body, `Loading connections failed (HTTP ${res.status}).`);
      const items = (res.body as { items?: { slug: string; state: string }[] } | null)?.items ?? [];
      return Object.fromEntries(items.map((i) => [i.slug, i.state]));
    },
    retry: false,
  });
}

function ConnectionsStep({ onMoved }: { onMoved: () => void }) {
  const states = useConnectionStates();
  const profile = useQuery(profileQuery);
  const a = useAdvance(onMoved);
  const tools = profile.data?.business_profile?.tools_detected ?? [];
  return (
    <Card data-testid="step-connections">
      <CardHeader>
        <CardTitle>Connections</CardTitle>
        <CardDescription>Add the keys FounderOS needs. Keys are entered and tested on Connections.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ItemGroup divided>
          {STEP_CONNECTIONS.map((c) => {
            const state = states.data?.[c.slug];
            return (
              <Item key={c.slug} size="sm" data-depends={c.slug}>
                <ItemContent>
                  <ItemTitle>{c.name}</ItemTitle>
                  <ItemDescription>{c.detail}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  {state ? <Badge tone={state === 'live' ? 'ok' : state === 'error' ? 'err' : 'neutral'}>{STATE_LABEL[state] ?? state}</Badge> : null}
                  {state !== 'live' ? <SetupLink slug={c.slug} /> : null}
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
        {tools.length ? <Muted>Your profile mentions {tools.join(', ')}. Connect them on Connections when you're ready.</Muted> : null}
        {a.error ? <ErrorLine live>{a.error}</ErrorLine> : null}
      </CardContent>
      <StepFooter step="connections" busy={a.busy} onMoved={onMoved} onNext={() => void a.run(() => onboardingStep('connections'))} />
    </Card>
  );
}

function TeamStep({ onMoved }: { onMoved: () => void }) {
  const { role } = useViewerRole();
  const [open, setOpen] = React.useState(false);
  const a = useAdvance(onMoved);
  return (
    <Card data-testid="step-team">
      <CardHeader>
        <CardTitle>Team</CardTitle>
        <CardDescription>Invite the people you work with. Optional; you can do it later from People.</CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" onClick={() => setOpen(true)}>
          New invite
        </Button>
        <NewInviteDialog open={open} onOpenChange={setOpen} viewer={role} />
        {a.error ? <ErrorLine live>{a.error}</ErrorLine> : null}
      </CardContent>
      <StepFooter step="team" busy={a.busy} onMoved={onMoved} onNext={() => void a.run(() => onboardingStep('team'))} />
    </Card>
  );
}

function DoneStep() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const setup = useQuery(setupQuery);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const t = setup.data?.totals;
  return (
    <Card data-testid="step-done">
      <CardHeader>
        <CardTitle>You're set up</CardTitle>
        <CardDescription>The rest of the checklist lives in Settings, Setup, and checks itself as things go live.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {t ? (
          <P>
            {t.verified + t.marked} of {t.total} bring-up steps done. {t.required_open === 0 ? 'Every required step is done.' : `${t.required_open} required steps are still open.`}
          </P>
        ) : setup.isPending ? (
          <Skeleton lines={2} />
        ) : null}
        <ItemGroup divided>
          {(setup.data?.phases ?? []).flatMap((p) =>
            p.steps
              .filter((s) => s.required && s.status === 'open')
              .map((s) => (
                <Item key={s.id} size="sm">
                  <ItemContent>
                    <ItemTitle>{s.title}</ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <Badge>Open</Badge>
                  </ItemActions>
                </Item>
              )),
          )}
        </ItemGroup>
        {error ? <ErrorLine live>{error}</ErrorLine> : null}
      </CardContent>
      <CardFooter>
        <Button
          variant="primary"
          busy={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await completeOnboarding();
              await qc.invalidateQueries({ queryKey: keys.all });
              await navigate({ to: '/' });
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          Go to Home
        </Button>
      </CardFooter>
    </Card>
  );
}
