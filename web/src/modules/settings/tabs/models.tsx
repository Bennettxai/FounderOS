import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { SettingsCard } from '@/components/settings';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Field, FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Muted } from '@/components/ui/typography';
import { modelsQuery, putModels, type Models, type ModelsInput } from '../api';
import { defineSaver, useDraft } from '../drafts';
import { MODEL_PATTERN, atLeast, rate, reasonFor } from '../model';
import { SetupLink, TabError, TabLoading, useViewerRole } from '../shared';

type Form = { provider: ModelsInput['provider']; agent: string; router: string; deep: string; cheap: string };
const ROLES = ['agent', 'router', 'deep', 'cheap'] as const;
const ROLE_NAME: Record<(typeof ROLES)[number], string> = { agent: 'Agent', router: 'Router', deep: 'Deep', cheap: 'Cheap' };
const PROVIDER_NAME: Record<string, string> = { install: 'Install default', anthropic: 'Anthropic', openai_compat: 'OpenAI-compatible gateway', stub: 'Fake model' };
const SOURCE_NAME: Record<string, string> = { workspace: 'This workspace', install: 'Install env', default: 'Default' };
const STATE: Record<string, { label: string; tone: 'ok' | 'accent' | 'err' | 'neutral' }> = {
  live: { label: 'Live', tone: 'ok' },
  key_saved: { label: 'Key saved', tone: 'accent' },
  error: { label: 'Error', tone: 'err' },
  not_set_up: { label: 'Not set up', tone: 'neutral' },
};

const toForm = (m: Models): Form => ({
  provider: m.provider.selected,
  agent: m.roles.agent.model ?? '',
  router: m.roles.router.model ?? '',
  deep: m.roles.deep.model ?? '',
  cheap: m.roles.cheap.model ?? '',
});

defineSaver<Form>('models', async (f) => {
  for (const r of ROLES) if (f[r] && !MODEL_PATTERN.test(f[r])) throw new Error(`The ${ROLE_NAME[r]} model id isn't valid.`);
  await putModels({ provider: f.provider, model_agent: f.agent || null, model_router: f.router || null, model_deep: f.deep || null, model_cheap: f.cheap || null });
});

export function ModelsTab() {
  const q = useQuery(modelsQuery);
  const { role } = useViewerRole();
  const canEdit = atLeast(role, 'admin');
  const server = React.useMemo(() => (q.data ? toForm(q.data) : undefined), [q.data]);
  const [form, setForm] = useDraft<Form>('models', server);
  if (q.isPending) return <TabLoading title="Model provider" />;
  if (q.error || !q.data || !form) return <TabError title="Model provider" error={q.error} onRetry={() => void q.refetch()} />;
  const m = q.data;
  const state = STATE[m.provider.state] ?? STATE.not_set_up!;
  const notSetUp = m.provider.state === 'not_set_up' && !m.provider.fake;
  const reason = canEdit ? undefined : reasonFor('admin');
  return (
    <>
      <SettingsCard title="Model provider" description="Which provider this workspace's agents call. A workspace choice wins over the install's.">
        <div data-depends="llm" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Muted>
              In use: {PROVIDER_NAME[m.provider.effective] ?? m.provider.effective} ({SOURCE_NAME[m.provider.source] ?? m.provider.source})
            </Muted>
            {m.provider.fake ? <Badge tone="warn">Fake</Badge> : <Badge tone={state.tone}>{state.label}</Badge>}
            {notSetUp ? <SetupLink slug="llm" hint="No model key is set up for this install or workspace." /> : null}
          </div>
          {m.provider.fake ? (
            <Alert tone="warn">
              <AlertTitle>Fake model on. No model is called.</AlertTitle>
              <AlertDescription>FOS_FAKES includes llm, so every model call answers with the deterministic stub.</AlertDescription>
            </Alert>
          ) : null}
          <RadioGroup variant="cards" value={form.provider} onValueChange={(v) => setForm({ ...form, provider: v as Form['provider'] })} aria-label="Provider" disabled={!canEdit} title={reason}>
            <RadioGroupItem value="install" description="Whatever LLM_PROVIDER and the install's keys say.">
              Install default
            </RadioGroupItem>
            <RadioGroupItem value="anthropic" description="Claude through the Messages API.">
              Anthropic
            </RadioGroupItem>
            <RadioGroupItem value="openai_compat" description="Any OpenAI-compatible gateway.">
              OpenAI-compatible gateway
            </RadioGroupItem>
          </RadioGroup>
        </div>
      </SettingsCard>
      <SettingsCard title="Models by role" description="Leave a role empty to use the install's model, then the default.">
        <Table data-testid="model-roles">
          <TableHeader>
            <TableRow>
              <TableHead>Role</TableHead>
              <TableHead>Model</TableHead>
              <TableHead>In use</TableHead>
              <TableHead>From</TableHead>
              <TableHead>In, per million tokens</TableHead>
              <TableHead>Out, per million tokens</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ROLES.map((r) => {
              const row = m.roles[r];
              const invalid = !!form[r] && !MODEL_PATTERN.test(form[r]);
              return (
                <TableRow key={r}>
                  <TableCell>{ROLE_NAME[r]}</TableCell>
                  <TableCell>
                    {m.available ? (
                      <Select value={form[r] || '__inherit'} onValueChange={(v) => setForm({ ...form, [r]: v === '__inherit' ? '' : String(v) })} disabled={!canEdit}>
                        <SelectTrigger size="sm" aria-label={`${ROLE_NAME[r]} model`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__inherit">Use the install's</SelectItem>
                          {m.available.map((id) => (
                            <SelectItem key={id} value={id}>
                              {id}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Field invalid={invalid}>
                        <Input
                          size="sm"
                          value={form[r]}
                          onChange={(e) => setForm({ ...form, [r]: e.target.value })}
                          placeholder={row.effective}
                          aria-label={`${ROLE_NAME[r]} model`}
                          disabled={!canEdit}
                          title={reason}
                          invalid={invalid}
                        />
                        <FieldError match={invalid}>Letters, digits and . _ : / @ - only</FieldError>
                      </Field>
                    )}
                  </TableCell>
                  <TableCell>
                    <code>{row.effective}</code>
                  </TableCell>
                  <TableCell>{SOURCE_NAME[row.source] ?? row.source}</TableCell>
                  <TableCell>{rate(row.price_in)}</TableCell>
                  <TableCell>{rate(row.price_out)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </SettingsCard>
    </>
  );
}
