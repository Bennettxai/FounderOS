import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { Copy, MoreHorizontal } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CodeBlock } from '@/components/ui/code-block';
import { Diff } from '@/components/ui/diff';
import { Combobox, ComboboxContent, ComboboxInput, ComboboxItem } from '@/components/ui/combobox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { FileTree, type TreeNode } from '@/components/ui/file-tree';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Sparkline } from '@/components/ui/sparkline';
import { Stat } from '@/components/ui/stat';
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Muted, P, Small } from '@/components/ui/typography';
import { agentsQuery } from '@/modules/agents/api';
import { useScreenContext } from '@/modules/agents/public';
import {
  addDep,
  fileContentQuery,
  linkAgent,
  patchSkill,
  reindexSkill,
  removeDep,
  runsQuery,
  saveBody,
  skillQuery,
  skillsKeys,
  skillsQuery,
  unlinkAgent,
  versionQuery,
  versionsQuery,
  type Skill,
  type SkillFile,
  type SkillVersion,
} from './api';
import { useCanManage } from './frame';
import { IndexState, SkillStatusBadge, roleReason, when } from './states';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `/skills/:slug` (§3.3): one skill. */
export function SkillPageScreen({ slug }: { slug: string }) {
  const q = useQuery(skillQuery(slug));
  return (
    <Page data-module="skills" data-skill={slug}>
      {q.isPending ? (
        <>
          <PageHeader title={slug} />
          <PageBody>
            <Card>
              <Skeleton lines={8} />
            </Card>
          </PageBody>
        </>
      ) : q.error ? (
        <>
          <PageHeader title={slug} />
          <PageBody>
            <ErrorLine
              data-testid="skill-error"
              action={
                <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
                  Retry
                </Button>
              }
            >
              {(q.error as { status?: number }).status === 404 ? `There is no skill ${slug} in this workspace.` : q.error.message}
            </ErrorLine>
          </PageBody>
        </>
      ) : (
        <SkillBody skill={q.data} />
      )}
    </Page>
  );
}

function SkillBody({ skill: s }: { skill: Skill }) {
  const qc = useQueryClient();
  const { can, known, admin } = useCanManage();
  const archived = s.status === 'archived';
  const editable = can && !archived;
  const reason = archived ? 'Archived skills are read only' : known ? roleReason(can, 'manager') : undefined;
  const refresh = React.useCallback(() => qc.invalidateQueries({ queryKey: skillsKeys.all }), [qc]);
  const [editing, setEditing] = React.useState(false);
  const [linking, setLinking] = React.useState(false);
  const router = useRouter();

  useScreenContext({
    title: `Skill ${s.slug}`,
    summary: [
      `Skill ${s.slug}: ${s.name} in ${s.domain} / ${s.group}.`,
      `Description: ${s.description}`,
      `Status ${s.status}, version ${s.version}, runs in 30 days ${s.runs_30d}.`,
      `Used by: ${s.used_by.map((u) => u.name).join(', ') || 'no agent'}.`,
      `Body (first 2,000 characters):\n${s.body.slice(0, 2000)}`,
    ].join('\n'),
    selectedIds: [s.id],
    quickActions: [
      { label: 'Improve this skill', prompt: `Improve the skill ${s.slug}.` },
      { label: 'Which agent should use this?', prompt: `Which agent should use the skill ${s.slug}?` },
    ],
  });

  const act = async (what: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      toast({ title: what, tone: 'ok' });
      await refresh();
    } catch (e) {
      toast.error(`${what} failed`, { description: errMsg(e) });
    }
  };

  return (
    <>
      <PageHeader
        breadcrumb={
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink href="/skills?view=list" onClick={(e) => (e.preventDefault(), void router.navigate({ to: '/skills', search: { view: 'list' } }))}>
                  Skills
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>{s.domain}</BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>{s.group}</BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{s.name}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        }
        title={<span data-testid="skill-title">{s.name}</span>}
        caption={
          <span className="inline-flex flex-wrap items-center gap-2">
            <SkillStatusBadge status={s.status} />
            <code className="font-mono text-faint" data-testid="skill-version">
              {s.version}
            </code>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Copy the version sha"
              onClick={() => void navigator.clipboard?.writeText(s.current_sha).then(() => toast({ title: 'Copied the version sha', tone: 'neutral' }), () => toast.error('Copy blocked'))}
            >
              <Copy />
            </Button>
          </span>
        }
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" variant="outline" data-testid="skill-actions" />}>
              <MoreHorizontal /> Actions
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={!editable} onClick={() => setEditing(true)} data-testid="skill-action-edit">
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!editable} onClick={() => setLinking(true)} data-testid="skill-action-link">
                Link to agent
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!editable || s.oe.state === 'not_configured'} onClick={() => void act('Sent to the brain again', () => reindexSkill(s.slug))}>
                Reindex
              </DropdownMenuItem>
              {archived ? (
                <DropdownMenuItem disabled={!admin} onClick={() => void act('Restored', () => patchSkill(s.slug, { status: 'live' }))} data-testid="skill-action-restore">
                  Restore
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem disabled={!admin} onClick={() => void act('Archived', () => patchSkill(s.slug, { status: 'archived' }))} data-testid="skill-action-archive">
                  Archive
                </DropdownMenuItem>
              )}
              {s.status === 'draft' ? (
                <DropdownMenuItem disabled={!editable} onClick={() => void act('Marked live', () => patchSkill(s.slug, { status: 'live' }))} data-testid="skill-action-live">
                  Mark live
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />
      <PageBody>
        <div className="flex flex-col gap-4">
          {s.status === 'draft' ? (
            <Alert tone="warn" data-testid="skill-draft-banner">
              <AlertTitle>Draft: flesh it out before agents rely on it</AlertTitle>
              <AlertDescription>Agents can load it already; their skills list marks it as a draft.</AlertDescription>
            </Alert>
          ) : null}
          {archived ? (
            <Alert data-testid="skill-archived-banner">
              <AlertTitle>Archived</AlertTitle>
              <AlertDescription>{admin ? 'Read only. Restore it from Actions.' : 'Read only. An admin can restore it.'}</AlertDescription>
            </Alert>
          ) : null}
          {s.warnings.length ? (
            <Alert tone="warn" data-testid="skill-warnings">
              <AlertTitle>Check the frontmatter</AlertTitle>
              <AlertDescription>
                {s.warnings.map((w) => (
                  <span key={w} className="block">
                    {w}
                  </span>
                ))}
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
            <div className="flex min-w-0 flex-col gap-4">
              <WhatItDoes skill={s} />
              {editing ? <Editor skill={s} onDone={() => setEditing(false)} refresh={refresh} /> : null}
              <Files skill={s} />
              <Versions skill={s} />
            </div>
            <div className="flex min-w-0 flex-col gap-4">
              <UsedBy skill={s} editable={editable} reason={reason} linking={linking} setLinking={setLinking} refresh={refresh} />
              <Deps skill={s} editable={editable} reason={reason} refresh={refresh} />
              <Runs slug={s.slug} />
              <Card className="flex flex-col gap-2 p-4" data-testid="skill-brain">
                <Small>Brain</Small>
                <IndexState state={s.oe.state} error={s.oe.error} />
                {s.oe.state === 'indexed' && s.oe.indexed_sha ? <Muted>Version {s.oe.indexed_sha.slice(0, 12)} is in the brain.</Muted> : null}
                {s.oe.state === 'failed' && s.oe.retry_at ? <Muted>Next try {when(s.oe.retry_at)}.</Muted> : null}
                {s.oe.state !== 'not_configured' ? (
                  <Button size="sm" variant="outline" className="self-start" disabled={!editable} disabledReason={reason} onClick={() => void act('Sent to the brain again', () => reindexSkill(s.slug))} data-testid="skill-reindex">
                    Reindex
                  </Button>
                ) : null}
              </Card>
            </div>
          </div>
        </div>
      </PageBody>
    </>
  );
}

function stripFrontmatter(body: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(body);
  return m ? body.slice(m[0].length) : body;
}

function WhatItDoes({ skill: s }: { skill: Skill }) {
  const [mode, setMode] = React.useState<'rendered' | 'raw'>('rendered');
  const text = stripFrontmatter(s.body).trim();
  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="skill-what">
      <div className="flex items-center justify-between gap-2">
        <Small>What it does</Small>
        <ToggleGroup value={[mode]} onValueChange={(v) => v[0] && setMode(v[0] as 'rendered' | 'raw')} aria-label="Body view" size="sm">
          <ToggleGroupItem value="rendered">Rendered</ToggleGroupItem>
          <ToggleGroupItem value="raw" data-testid="skill-raw">
            Raw
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <P data-testid="skill-description">{s.description}</P>
      {mode === 'raw' ? (
        <CodeBlock code={s.body} language="markdown" filename="SKILL.md" maxHeight={480} wrap />
      ) : (
        <div className="flex flex-col gap-2" data-testid="skill-rendered">
          {text ? text.split(/\n{2,}/).map((para, i) => <P key={i} className="whitespace-pre-wrap">{para.replace(/^#+\s*/, '')}</P>) : <Muted>The body is empty.</Muted>}
        </div>
      )}
    </Card>
  );
}

function Editor({ skill: s, onDone, refresh }: { skill: Skill; onDone: () => void; refresh: () => Promise<void> }) {
  const [text, setText] = React.useState(s.body);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [stale, setStale] = React.useState(false);
  const base = React.useRef(s.current_sha);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const out = await saveBody(s.slug, text, base.current);
      toast({ title: out.current_sha === base.current ? 'Nothing changed' : `Saved version ${out.version}`, tone: 'ok' });
      await refresh();
      onDone();
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'stale_version') setStale(true);
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="skill-editor">
      <Field>
        <FieldLabel>SKILL.md</FieldLabel>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} autosize minRows={12} maxRows={40} aria-label="SKILL.md" className="font-mono" data-testid="skill-editor-text" />
        <FieldDescription>Save makes a new version when anything changed. The frontmatter name must stay {s.slug}.</FieldDescription>
      </Field>
      {stale ? (
        <Alert tone="err" live data-testid="skill-stale">
          <AlertTitle>Someone saved a newer version; reload to see it</AlertTitle>
          <AlertDescription>Your text is still here. Copy it, reload, and apply your change again.</AlertDescription>
        </Alert>
      ) : error ? (
        <ErrorLine live>{error}</ErrorLine>
      ) : null}
      <div className="flex gap-2">
        <Button size="sm" variant="primary" busy={busy} onClick={() => void save()} data-testid="skill-save">
          Save
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        {stale ? (
          <Button size="sm" variant="outline" onClick={() => void refresh().then(onDone)} data-testid="skill-reload">
            Reload
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

function fileTree(files: SkillFile[]): TreeNode[] {
  const root: TreeNode[] = [];
  const folders = new Map<string, TreeNode>();
  const ensure = (path: string): TreeNode[] => {
    if (!path) return root;
    const f = folders.get(path);
    if (f) return f.children!;
    const parentPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const node: TreeNode = { id: `dir:${path}`, name: path.split('/').pop()!, kind: 'folder', children: [] };
    folders.set(path, node);
    ensure(parentPath).push(node);
    return node.children!;
  };
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    ensure(dir).push({ id: f.path, name: f.path.split('/').pop()!, kind: 'file' });
  }
  return root;
}

function Files({ skill: s }: { skill: Skill }) {
  const [sel, setSel] = React.useState<string>('SKILL.md');
  const nodes = React.useMemo(() => fileTree(s.files), [s.files]);
  const content = useQuery({ ...fileContentQuery(s.slug, sel), enabled: s.files.some((f) => f.path === sel) });
  return (
    <Card className="grid gap-3 p-4 md:grid-cols-[14rem_minmax(0,1fr)]" data-testid="skill-files">
      <div className="flex flex-col gap-2">
        <Small>Files</Small>
        <FileTree nodes={nodes} label="Files of the current version" selectedId={sel} onSelect={(n) => (n.kind === 'file' ? setSel(n.id) : undefined)} defaultExpanded={[...new Set(s.files.filter((f) => f.path.includes('/')).map((f) => `dir:${f.path.split('/')[0]}`))]} />
      </div>
      <div className="min-w-0">
        {content.isPending ? (
          <Skeleton lines={4} />
        ) : content.error ? (
          <ErrorLine>{content.error.message}</ErrorLine>
        ) : content.data && 'content' in content.data && typeof content.data.content === 'string' ? (
          <CodeBlock code={content.data.content} filename={sel} maxHeight={360} wrap />
        ) : content.data?.signed_url ? (
          <Button size="sm" variant="outline" render={<a href={content.data.signed_url} target="_blank" rel="noreferrer" />}>
            Download {sel}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

function UsedBy({ skill: s, editable, reason, linking, setLinking, refresh }: { skill: Skill; editable: boolean; reason?: string; linking: boolean; setLinking: (v: boolean) => void; refresh: () => Promise<void> }) {
  const agents = useQuery({ ...agentsQuery, enabled: editable });
  const cardRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!linking) return;
    cardRef.current?.scrollIntoView({ block: 'center' });
    cardRef.current?.querySelector('input')?.focus();
    setLinking(false);
  }, [linking, setLinking]);
  const [error, setError] = React.useState<string | null>(null);
  const linked = new Set(s.used_by.map((u) => u.agent_id));
  const free = (agents.data ?? []).filter((a) => !linked.has(a.id));
  const link = async (id: string) => {
    setError(null);
    try {
      await linkAgent(s.slug, id);
      toast({ title: 'Linked', tone: 'ok' });
      setLinking(false);
      await refresh();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  return (
    <Card ref={cardRef} className="flex flex-col gap-2 p-4" data-testid="skill-used-by">
      <Small>Used by</Small>
      {s.used_by.length ? (
        <ItemGroup divided>
          {s.used_by.map((u) => (
            <Item key={u.agent_id} size="sm" data-testid="skill-used-by-row" data-agent={u.agent_id}>
              <ItemContent>
                <ItemTitle>{u.name}</ItemTitle>
                <ItemDescription>{u.pinned_sha ? `Pinned to ${u.pinned_sha.slice(0, 12)}` : 'Follows the latest version'}</ItemDescription>
              </ItemContent>
              {editable ? (
                <ItemActions>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void unlinkAgent(s.slug, u.agent_id).then(
                        () => (toast({ title: `Unlinked ${u.name}`, tone: 'neutral' }), refresh()),
                        (e) => setError(errMsg(e)),
                      )
                    }
                    data-testid="skill-unlink"
                  >
                    Unlink
                  </Button>
                </ItemActions>
              ) : null}
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Muted data-testid="skill-used-by-empty">No agent uses it yet.</Muted>
      )}
      {editable ? (
        <Combobox items={free.map((a) => a.id)} itemToStringLabel={(id: string) => free.find((a) => a.id === id)?.name ?? id} onValueChange={(v) => (v ? void link(String(v)) : undefined)}>
          <ComboboxInput size="sm" placeholder="Link an agent" aria-label="Link an agent" />
          <ComboboxContent emptyText="Every agent uses it already.">
            {(id: string) => (
              <ComboboxItem key={id} value={id} data-testid="skill-link-option">
                {free.find((a) => a.id === id)?.name ?? id}
              </ComboboxItem>
            )}
          </ComboboxContent>
        </Combobox>
      ) : !editable && reason ? (
        <Muted>{reason}</Muted>
      ) : null}
      {error ? <ErrorLine live>{error}</ErrorLine> : null}
    </Card>
  );
}

function Deps({ skill: s, editable, reason, refresh }: { skill: Skill; editable: boolean; reason?: string; refresh: () => Promise<void> }) {
  const all = useQuery({ ...skillsQuery({}), enabled: editable });
  const [error, setError] = React.useState<string | null>(null);
  const options = (all.data ?? []).map((x) => x.slug).filter((x) => x !== s.slug && !s.builds_on.includes(x));
  const add = async (slug: string) => {
    setError(null);
    try {
      await addDep(s.slug, slug);
      toast({ title: `${s.slug} now builds on ${slug}`, tone: 'ok' });
      await refresh();
    } catch (e) {
      setError(errMsg(e));
    }
  };
  const list = (title: string, items: string[], empty: string, removable: boolean, testId: string) => (
    <section className="flex flex-col gap-1" data-testid={testId}>
      <Small>{title}</Small>
      {items.length ? (
        <ItemGroup>
          {items.map((x) => (
            <Item key={x} size="sm" variant="outline">
              <ItemContent>
                <ItemTitle>
                  <Link to="/skills/$slug" params={{ slug: x }}>
                    {x}
                  </Link>
                </ItemTitle>
              </ItemContent>
              {removable && editable ? (
                <ItemActions>
                  <Button size="sm" variant="ghost" onClick={() => void removeDep(s.slug, x).then(refresh, (e) => setError(errMsg(e)))}>
                    Remove
                  </Button>
                </ItemActions>
              ) : null}
            </Item>
          ))}
        </ItemGroup>
      ) : (
        <Muted>{empty}</Muted>
      )}
    </section>
  );
  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="skill-deps">
      {list('Builds on', s.builds_on, 'Builds on nothing.', true, 'skill-builds-on')}
      {editable ? (
        <Combobox items={options} onValueChange={(v) => (v ? void add(String(v)) : undefined)}>
          <ComboboxInput size="sm" placeholder="Builds on a skill" aria-label="Add a skill it builds on" />
          <ComboboxContent emptyText="No other skill.">
            {(slug: string) => (
              <ComboboxItem key={slug} value={slug} data-testid="skill-dep-option">
                {slug}
              </ComboboxItem>
            )}
          </ComboboxContent>
        </Combobox>
      ) : reason ? (
        <Muted>{reason}</Muted>
      ) : null}
      {error ? (
        <ErrorLine live data-testid="skill-dep-error">
          {error}
        </ErrorLine>
      ) : null}
      {list('Used in', s.used_in, 'No skill builds on it.', false, 'skill-used-in')}
    </Card>
  );
}

function Runs({ slug }: { slug: string }) {
  const q = useQuery(runsQuery(slug));
  const router = useRouter();
  const src = 'Agent runs that loaded this skill';
  return (
    <Card className="flex flex-col gap-3 p-4" data-testid="skill-runs">
      <Small>Runs</Small>
      {q.isPending ? (
        <Skeleton lines={3} />
      ) : q.error ? (
        <ErrorLine>{q.error.message}</ErrorLine>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Stat label="7 days" value={q.data.stats.d7} source={src} />
            <Stat label="30 days" value={q.data.stats.d30} source={src} />
            <Stat label="All time" value={q.data.stats.total} source={src} />
          </div>
          <Sparkline values={q.data.stats.daily} label="Runs per day, last 30 days" width={300} height={36} area />
          {q.data.items.length ? (
            <ItemGroup divided>
              {q.data.items.map((r) => (
                <Item key={r.run_id} size="sm" href={r.href} onClick={(e) => (e.preventDefault(), void router.navigate({ href: r.href }))} data-testid="skill-run-row">
                  <ItemContent>
                    <ItemTitle>{r.agent.name}</ItemTitle>
                    <ItemDescription>
                      {when(r.at)} · {r.version}
                    </ItemDescription>
                  </ItemContent>
                  <Badge tone={r.ok === false ? 'err' : r.ok ? 'ok' : 'neutral'} variant="outline">
                    {r.ok === false ? 'Failed' : r.ok ? 'Done' : 'Running'}
                  </Badge>
                </Item>
              ))}
            </ItemGroup>
          ) : (
            <Muted>No agent has loaded it yet.</Muted>
          )}
        </>
      )}
    </Card>
  );
}

function Versions({ skill: s }: { skill: Skill }) {
  const q = useQuery(versionsQuery(s.slug));
  const [open, setOpen] = React.useState<string | null>(null);
  const [compare, setCompare] = React.useState<{ from: string; to: string } | null>(null);
  const body = useQuery({ ...versionQuery(s.slug, open ?? ''), enabled: !!open });
  const list = q.data ?? [];
  return (
    <Card className="flex flex-col gap-2 p-4" data-testid="skill-versions">
      <Small>Versions</Small>
      {q.isPending ? (
        <Skeleton lines={3} />
      ) : q.error ? (
        <ErrorLine>{q.error.message}</ErrorLine>
      ) : (
        <Table>
          <TableCaption hidden>Versions of {s.slug}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>Version</TableHead>
              <TableHead>When</TableHead>
              <TableHead>By</TableHead>
              <TableHead numeric>Files</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.map((v, i) => {
              // newest first: the version before this one is the next row
              const prev = list[i + 1];
              return (
                <TableRow key={v.sha} data-testid="skill-version-row">
                  <TableCell>
                    <code className="font-mono text-faint">{v.sha.slice(0, 12)}</code>
                    {v.sha === s.current_sha ? (
                      <Badge size="xs" tone="accent" className="ms-2">
                        Current
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell>{when(v.created_at)}</TableCell>
                  <TableCell>{v.created_by ? (v.created_by.startsWith('agent:') ? 'An agent' : 'A person') : 'Not recorded'}</TableCell>
                  <TableCell numeric>{v.files.length}</TableCell>
                  <TableCell>
                    <span className="inline-flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setOpen(v.sha)}>
                        Open
                      </Button>
                      {prev ? (
                        <Button size="sm" variant="ghost" onClick={() => setCompare({ from: prev.sha, to: v.sha })} data-testid="skill-version-changes" aria-label={`Changes in ${v.sha.slice(0, 12)}`}>
                          Changes
                        </Button>
                      ) : null}
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <Sheet open={!!open} onOpenChange={(o) => (!o ? setOpen(null) : undefined)}>
        <SheetContent side="right" size={560}>
          <SheetHeader>
            <SheetTitle>Version {open?.slice(0, 12)}</SheetTitle>
          </SheetHeader>
          <SheetBody>{body.isPending ? <Skeleton lines={6} /> : body.data ? <CodeBlock code={body.data.body} filename="SKILL.md" wrap maxHeight={640} /> : body.error ? <ErrorLine>{body.error.message}</ErrorLine> : null}</SheetBody>
        </SheetContent>
      </Sheet>
      <Sheet open={!!compare} onOpenChange={(o) => (!o ? setCompare(null) : undefined)}>
        <SheetContent side="right" size={640} data-testid="skill-version-diff">
          <SheetHeader>
            <SheetTitle>Changes in {compare?.to.slice(0, 12)}</SheetTitle>
          </SheetHeader>
          <SheetBody className="flex flex-col gap-3">{compare ? <VersionDiff slug={s.slug} versions={list} compare={compare} onCompare={setCompare} /> : null}</SheetBody>
        </SheetContent>
      </Sheet>
    </Card>
  );
}

/** Two versions' SKILL.md through the library's diff (§3.4); "Compare with" picks the older side. */
function VersionDiff({ slug, versions, compare, onCompare }: { slug: string; versions: SkillVersion[]; compare: { from: string; to: string }; onCompare: (c: { from: string; to: string }) => void }) {
  const a = useQuery(versionQuery(slug, compare.from));
  const b = useQuery(versionQuery(slug, compare.to));
  const others = versions.filter((v) => v.sha !== compare.to).map((v) => ({ value: v.sha, label: v.sha.slice(0, 12) }));
  return (
    <>
      <Field>
        <FieldLabel>Compare with</FieldLabel>
        <Select value={compare.from} onValueChange={(v) => v && onCompare({ ...compare, from: String(v) })} items={others}>
          <SelectTrigger size="sm" aria-label="Compare with">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {others.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {a.isPending || b.isPending ? (
        <Skeleton lines={6} />
      ) : a.error || b.error ? (
        <ErrorLine>{(a.error ?? b.error)?.message}</ErrorLine>
      ) : a.data && b.data ? (
        <Diff before={a.data.body} after={b.data.body} file={`SKILL.md, ${compare.from.slice(0, 12)} to ${compare.to.slice(0, 12)}`} maxHeight={640} />
      ) : null}
    </>
  );
}
