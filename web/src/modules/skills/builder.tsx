import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { Muted, Small } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import { createSkill, proposeSkill, skillsKeys, skillsQuery, type SkillProposal } from './api';
import { useCanManage } from './frame';
import { roleReason } from './states';

export const DESCRIBE_MIN = 20;
export const DESCRIBE_MAX = 1024;

/** GladOS's toKebabCase (the Go port is the authority; this is the live preview). */
export function toKebab(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

/** The first free name with a -2, -3 ... suffix. */
export function freeName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  for (let n = 2; n < 1000; n++) {
    const suffix = `-${n}`;
    const cand = name.slice(0, 60 - suffix.length).replace(/-+$/g, '') + suffix;
    if (!taken.has(cand)) return cand;
  }
  return name;
}

/** `/skills/new` (§3.4): describe, place and name, create. */
export function SkillBuilderScreen() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { can, known } = useCanManage();
  const existing = useQuery(skillsQuery({ status: 'all' }));
  const taken = React.useMemo(() => new Set((existing.data ?? []).map((s) => s.slug)), [existing.data]);
  const [desc, setDesc] = React.useState('');
  const [proposal, setProposal] = React.useState<SkillProposal | null>(null);
  const [proposing, setProposing] = React.useState(false);
  const [pick, setPick] = React.useState('0');
  const [domain, setDomain] = React.useState('');
  const [group, setGroup] = React.useState('');
  const [name, setName] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);

  useScreenContext({
    title: 'New skill',
    summary: desc ? `The description typed so far:\n${desc}` : 'No description typed yet.',
    selectedIds: [],
    quickActions: [{ label: 'Draft the body for this skill', prompt: `Draft the body for a skill that does this: ${desc || '(not described yet)'}` }],
  });

  const placements = proposal ? [proposal.proposed, ...proposal.alternates] : [];
  const onlyGeneral = proposal ? placements.length === 1 && placements[0].domain === 'General' && placements[0].group === 'Uncategorised' : false;
  const slug = toKebab(name);
  const collision = slug !== '' && taken.has(slug);
  const suggestion = collision ? (proposal?.suggestion && toKebab(proposal.name) === slug ? proposal.suggestion : freeName(slug, taken)) : null;
  const chosen = pick === 'other' ? { domain: domain.trim(), group: group.trim() } : placements[Number(pick)] ?? null;
  const descOk = desc.trim().length >= DESCRIBE_MIN && desc.trim().length <= DESCRIBE_MAX;
  const placementOk = !!chosen && !!chosen.domain && !!chosen.group && !chosen.domain.includes('/') && !chosen.group.includes('/');
  const createReason = !can ? (known ? roleReason(false, 'manager') : 'Checking your role') : !descOk ? 'Describe it in 20 to 1,024 characters' : !placementOk ? 'Choose a Domain and a Group' : !slug ? 'Give it a name' : collision ? 'That name is taken' : undefined;

  const propose = async () => {
    setProposing(true);
    setError(null);
    try {
      const p = await proposeSkill(desc.trim());
      setProposal(p);
      setPick('0');
      setName(p.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setProposing(false);
    }
  };
  const create = async () => {
    if (!chosen) return;
    setCreating(true);
    setError(null);
    try {
      const s = await createSkill({ name: slug, description: desc.trim(), domain: chosen.domain, group: chosen.group });
      toast({ title: `Created the draft skill ${s.slug}`, tone: 'ok' });
      await qc.invalidateQueries({ queryKey: skillsKeys.all });
      void navigate({ to: '/skills/$slug', params: { slug: s.slug } });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Page data-module="skills" data-skills-view="new">
      <PageHeader title="New skill" caption="Describe it, check where it goes and what it's called, then create a draft. Nothing is written until you press Create." />
      <PageBody>
        <div className="flex max-w-3xl flex-col gap-4">
          <Card className="flex flex-col gap-3 p-4" data-testid="builder-describe">
            <Small>1 Describe</Small>
            <Field>
              <FieldLabel>Describe the new skill</FieldLabel>
              <Textarea value={desc} onChange={(e) => setDesc(e.target.value)} autosize minRows={4} maxLength={DESCRIBE_MAX} aria-label="Describe the new skill" data-testid="builder-description" />
              <FieldDescription>
                {desc.trim().length}/{DESCRIBE_MAX}, at least {DESCRIBE_MIN}.
              </FieldDescription>
            </Field>
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => void propose()} busy={proposing} disabled={!descOk} disabledReason={descOk ? undefined : 'Describe it in 20 to 1,024 characters'} data-testid="builder-propose">
                Propose
              </Button>
              {proposing ? <Spinner label="Proposing" /> : null}
            </div>
          </Card>

          {proposal ? (
            <Card className="flex flex-col gap-3 p-4" data-testid="builder-place">
              <Small>2 Place and name</Small>
              {onlyGeneral ? (
                <Alert data-testid="builder-general">
                  <AlertTitle>No groups to match yet</AlertTitle>
                  <AlertDescription>The registry has no skills like this one, so it goes in General / Uncategorised unless you pick Other.</AlertDescription>
                </Alert>
              ) : null}
              <RadioGroup value={pick} onValueChange={(v) => setPick(String(v))} aria-label="Where it goes" data-testid="builder-placements">
                {placements.map((p, i) => (
                  <RadioGroupItem key={p.domain + p.group} value={String(i)} description={i === 0 ? 'Proposed' : 'Alternate'} data-testid="builder-placement">
                    {p.domain} / {p.group}
                  </RadioGroupItem>
                ))}
                <RadioGroupItem value="other" data-testid="builder-placement-other">
                  Other
                </RadioGroupItem>
              </RadioGroup>
              {pick === 'other' ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel>Domain</FieldLabel>
                    <Input value={domain} onChange={(e) => setDomain(e.target.value)} maxLength={60} aria-label="Domain" data-testid="builder-domain" />
                  </Field>
                  <Field>
                    <FieldLabel>Group</FieldLabel>
                    <Input value={group} onChange={(e) => setGroup(e.target.value)} maxLength={60} aria-label="Group" data-testid="builder-group" />
                  </Field>
                </div>
              ) : null}
              <Field>
                <FieldLabel>Name</FieldLabel>
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} aria-label="Name" data-testid="builder-name" />
                <FieldDescription data-testid="builder-slug">
                  Slug: {slug || 'Give it a name with letters or numbers'}
                  {chosen && slug ? ` · ${chosen.domain || 'Domain'} / ${chosen.group || 'Group'} / ${slug}` : ''}
                </FieldDescription>
                {collision ? <FieldError>A skill named {slug} already exists.</FieldError> : null}
              </Field>
              {collision && suggestion ? (
                <Alert tone="warn" data-testid="builder-collision">
                  <AlertTitle>{slug} is taken</AlertTitle>
                  <AlertDescription className="flex flex-wrap items-center gap-2">
                    Use {suggestion} instead?
                    <Button size="sm" variant="outline" onClick={() => setName(suggestion)} data-testid="builder-use-suggestion">
                      Use {suggestion}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : null}
            </Card>
          ) : null}

          {proposal ? (
            <Card className="flex flex-col gap-3 p-4" data-testid="builder-create">
              <Small>3 Create</Small>
              <Muted>It lands as a draft with a SKILL.md and a GROUP file; flesh it out on its page before agents rely on it.</Muted>
              <Button size="sm" variant="primary" className="self-start" busy={creating} disabled={!!createReason} disabledReason={createReason} onClick={() => void create()} data-testid="builder-create-button">
                Create
              </Button>
            </Card>
          ) : null}
          {error ? <ErrorLine live>{error}</ErrorLine> : null}
        </div>
      </PageBody>
    </Page>
  );
}
