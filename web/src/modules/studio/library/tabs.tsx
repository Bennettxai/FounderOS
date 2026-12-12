import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { MediaLibrary, type MediaItem } from '@/components/media-library';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { CodeBlock } from '@/components/ui/code-block';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import {
  assetsQuery,
  banAsset,
  createAsset,
  patchAsset,
  ruleAction,
  rulesQuery,
  skillQuery,
  skillsQuery,
  studioKeys,
  stylesQuery,
  unbanAsset,
  uploadFile,
  type Asset,
  type Rule,
  type Style,
} from '../api';
import { useLayoutTag } from '@/lib/layout-tag';
import { AddRuleDialog, RecipeDialog, TrainDialog } from '../sheets/library';
import { StudioErrorLine, atLeast, messageOf, useStudioRole } from '../states';

export const STATUS_TONE: Record<string, 'neutral' | 'accent' | 'ok' | 'warn'> = { training: 'accent', review: 'warn', ready: 'ok', archived: 'neutral' };
export const statusLabel = (s: string) => s[0]!.toUpperCase() + s.slice(1);

// ---- styles (W09-28) ----

/**
 * The family each style groups under: lettered variants of one family share a
 * header (the kit MediaLibrary's group); a family of one stands alone.
 */
export function styleFamilies(items: Style[]): { groups: { id: string; label: string; description: string }[]; familyOf: (s: Style) => string | undefined } {
  const byFamily = new Map<string, Style[]>();
  for (const s of items) if (s.family) byFamily.set(s.family, [...(byFamily.get(s.family) ?? []), s]);
  const groups = [...byFamily]
    .filter(([, list]) => list.length > 1)
    .map(([family, list]) => {
      const letters = list.map((s) => s.variant).filter((v): v is string => !!v).sort();
      return { id: family, label: family, description: letters.length ? `Variants ${letters.join(', ')}` : '' };
    });
  const grouped = new Set(groups.map((g) => g.id));
  return { groups, familyOf: (s) => (s.family && grouped.has(s.family) ? s.family : undefined) };
}

/** A portrait card (W09-28): 9:16 thumb with its loop, the name, "{format} · {n} skills", the status, variant and From GladOS chips. */
function styleItem(s: Style, group?: string): MediaItem {
  return {
    id: s.id,
    kind: 'video',
    title: s.name,
    thumb: s.poster_url ?? s.thumb_url ?? undefined,
    previewSrc: s.loop_url ?? undefined,
    subcaption: `${s.format} · ${s.skills.length} ${s.skills.length === 1 ? 'skill' : 'skills'}`,
    group,
    slot: (
      <>
        <Badge size="xs" tone={STATUS_TONE[s.status] ?? 'neutral'}>
          {statusLabel(s.status)}
        </Badge>
        {s.variant ? (
          <Badge size="xs" variant="outline">
            Variant {s.variant}
          </Badge>
        ) : null}
        {s.imported ? (
          <Badge size="xs" variant="outline">
            From GladOS
          </Badge>
        ) : null}
      </>
    ),
  };
}

export function StylesTab() {
  const q = useQuery(stylesQuery());
  const { role } = useStudioRole();
  const navigate = useNavigate();
  const [dialog, setDialog] = React.useState<'train' | 'recipe' | null>(null);
  const open = (it: MediaItem) => void navigate({ to: '/studio/library/styles/$id', params: { id: it.id } });
  const styles = q.data?.items ?? [];
  const { groups, familyOf } = styleFamilies(styles);
  // W16's record measures the first group's tile grid (columns of 216) and its first card,
  // both drawn inside the kit MediaLibrary's portrait layout.
  const gridRef = React.useRef<HTMLDivElement>(null);
  useLayoutTag(gridRef, '[data-slot="media-group"] > div:has(> [data-slot="media-tile"])', 'studio-library.grid');
  useLayoutTag(gridRef, '[data-slot="media-tile"]', 'studio-library.card');
  return (
    <div className="flex flex-col gap-4" data-testid="styles-tab">
      <div className="flex gap-2">
        {atLeast(role, 'manager') ? (
          <Button size="sm" variant="primary" onClick={() => setDialog('train')} data-testid="train-style">
            Train a style
          </Button>
        ) : null}
        {atLeast(role, 'admin') ? (
          <Button size="sm" variant="outline" onClick={() => setDialog('recipe')}>
            New recipe
          </Button>
        ) : null}
      </div>
      <div ref={gridRef} className="flex flex-col gap-6" data-region="studio.library.styles" data-testid="styles-grid">
        {q.isPending ? (
          <Skeleton lines={4} />
        ) : q.error ? (
          <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />
        ) : styles.length ? (
          <MediaLibrary label="Styles" layout="portrait" groups={groups} items={styles.map((s) => styleItem(s, familyOf(s)))} onOpen={open} />
        ) : (
          <Empty data-testid="no-styles">
            <EmptyHeader>
              <EmptyTitle>No styles yet. Train one from a few reels you like, or write a recipe.</EmptyTitle>
              <EmptyDescription>A style picks the skills and notes an edit uses.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
      {dialog === 'train' ? <TrainDialog onClose={() => setDialog(null)} /> : null}
      {dialog === 'recipe' ? <RecipeDialog onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

// ---- skills (W09-32) ----

export function SkillsTab() {
  const q = useQuery(skillsQuery);
  const [open, setOpen] = React.useState<string | null>(null);
  const one = useQuery({ ...skillQuery(open ?? ''), enabled: !!open });
  if (q.isPending) return <Skeleton lines={4} />;
  if (q.error) return <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />;
  const imported = q.data.items.some((s) => s.origin === 'import');
  return (
    <div className="flex flex-col gap-4" data-testid="skills-tab">
      {imported ? (
        <Chip size="compact" className="self-start" data-testid="skills-imported">
          Imported from GladOS. The first worker sync replaces it.
        </Chip>
      ) : null}
      {!q.data.items.length ? (
        <Muted data-testid="no-skills">Skills arrive with the render pipeline when a worker first connects.</Muted>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Skill</TableHead>
              <TableHead>Description</TableHead>
              <TableHead>Version</TableHead>
              <TableHead>Used by</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {q.data.items.map((s) => (
              <TableRow key={s.slug} interactive onClick={() => setOpen(s.slug)} data-testid="skill-row">
                <TableCell>{s.name || s.slug}</TableCell>
                <TableCell className="max-w-80 truncate">{s.description}</TableCell>
                <TableCell className="font-mono">{s.version}</TableCell>
                <TableCell>
                  Used by {s.used_by} {s.used_by === 1 ? 'style' : 'styles'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {open ? (
        <Card padding="sm" className="flex flex-col gap-2" data-testid="skill-body">
          {one.isPending ? (
            <Skeleton lines={4} />
          ) : one.data ? (
            <>
              <ScrollArea className="max-h-96">
                <CodeBlock code={one.data.body ?? ''} language="markdown" filename="SKILL.md" />
              </ScrollArea>
              <Muted>Versions: {(one.data.versions ?? []).map((v) => v.version).join(', ') || one.data.version}</Muted>
            </>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}

// ---- rules (W09-31) ----

function RuleRow({ r, admin, onAct, styles }: { r: Rule; admin: boolean; onAct: (id: string, a: 'promote' | 'dismiss' | 'retire') => void; styles: Map<string, string> }) {
  const origin = r.origin ? `From ${r.origin.name ?? 'a style'}${r.origin.version != null ? ` v${r.origin.version}` : ''}` : null;
  const history = r.history ?? [];
  return (
    <Item size="sm" data-testid="rule-row" data-rule={r.id} data-kind={r.kind}>
      <ItemContent className="gap-1.5">
        <ItemTitle className="whitespace-normal">{r.body}</ItemTitle>
        <ItemDescription className="flex flex-wrap items-center gap-1.5">
          <Badge size="xs" variant="outline">
            {r.category}
          </Badge>
          {r.hard ? (
            <Badge size="xs" tone="warn">
              Hard
            </Badge>
          ) : null}
          {r.scope === 'style' && r.style_id ? <span>{styles.get(r.style_id) ?? 'A style'}</span> : null}
          {r.scope === 'skill' && r.skill_slug ? <span>Skill {r.skill_slug}</span> : null}
          {r.kind === 'check' ? <span data-testid="rule-fired">fired {r.fired_count}</span> : null}
          {origin ? <span data-testid="rule-origin">{origin}</span> : null}
          {r.status === 'suggested' ? <span>Seen {r.seen_count} times</span> : null}
        </ItemDescription>
        {r.kind === 'check' ? (
          r.check ? (
            <div data-testid="rule-check">
              <CodeBlock code={JSON.stringify(r.check, null, 2)} language="json" filename="Check" />
            </div>
          ) : (
            <Muted data-testid="rule-check-missing">This check rule has no check yet, so it doesn't run.</Muted>
          )
        ) : null}
        {history.length ? (
          <Collapsible>
            <CollapsibleTrigger render={<Button size="sm" variant="ghost" className="self-start" />}>History ({history.length})</CollapsibleTrigger>
            <CollapsibleContent>
              <ItemGroup data-testid="rule-history">
                {history.map((h, i) => (
                  <Item key={i} size="sm">
                    <ItemContent>
                      <ItemTitle>
                        {statusLabel(h.action)} · {h.at.slice(0, 10)}
                      </ItemTitle>
                      {h.before || h.after ? (
                        <ItemDescription className="whitespace-normal" data-testid="rule-change">
                          {h.before ? `Before: ${JSON.stringify(h.before)}` : ''} {h.after ? `After: ${JSON.stringify(h.after)}` : ''}
                        </ItemDescription>
                      ) : null}
                    </ItemContent>
                  </Item>
                ))}
              </ItemGroup>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </ItemContent>
      {admin ? (
        <ItemActions>
          {r.status === 'suggested' ? (
            <>
              <Button size="sm" variant="ghost" onClick={() => onAct(r.id, 'promote')}>
                Promote
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onAct(r.id, 'dismiss')}>
                Not now
              </Button>
            </>
          ) : r.status === 'active' ? (
            <Button size="sm" variant="ghost" onClick={() => onAct(r.id, 'retire')}>
              Retire
            </Button>
          ) : null}
        </ItemActions>
      ) : null}
    </Item>
  );
}

export function RulesTab() {
  const qc = useQueryClient();
  const { role } = useStudioRole();
  const admin = atLeast(role, 'admin');
  const q = useQuery(rulesQuery({}));
  const styles = useQuery(stylesQuery());
  const [adding, setAdding] = React.useState(false);
  const act = async (id: string, a: 'promote' | 'dismiss' | 'retire') => {
    try {
      await ruleAction(id, a);
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  const names = new Map((styles.data?.items ?? []).map((s) => [s.id, s.name]));
  const all = (q.data?.items ?? []).filter((r) => r.status !== 'dismissed' && r.status !== 'retired');
  const sections: { id: string; title: string; rows: Rule[] }[] = [
    { id: 'suggested', title: 'Suggested', rows: all.filter((r) => r.status === 'suggested') },
    { id: 'universal', title: 'Universal', rows: all.filter((r) => r.status === 'active' && (r.scope === 'universal' || r.scope === 'skill')) },
    { id: 'style', title: 'Per style', rows: all.filter((r) => r.status === 'active' && r.scope === 'style') },
  ];
  return (
    <div className="flex flex-col gap-5" data-testid="rules-tab" data-layout="studio-library.rules" data-region="studio.library.rules">
      <div className="flex gap-2">
        {atLeast(role, 'manager') ? (
          <Button size="sm" variant="primary" onClick={() => setAdding(true)}>
            Add rule
          </Button>
        ) : null}
      </div>
      {q.isPending ? (
        <Skeleton lines={4} />
      ) : q.error ? (
        <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        sections.map((sec) => (
          <section key={sec.id} className="flex flex-col gap-2" aria-label={sec.title} data-testid={sec.id === 'suggested' ? 'suggested-rules' : `rules-${sec.id}`}>
            <h3 className="m-0 text-cap font-normal uppercase tracking-wider text-g-muted">
              {sec.title} <span className="tabular-nums">{sec.rows.length}</span>
            </h3>
            {sec.rows.length ? (
              <ItemGroup divided>
                {sec.rows.map((r) => (
                  <RuleRow key={r.id} r={r} admin={admin} onAct={(id, a) => void act(id, a)} styles={names} />
                ))}
              </ItemGroup>
            ) : (
              <Muted>{sec.id === 'suggested' ? 'Nothing suggested right now.' : 'No rules here yet.'}</Muted>
            )}
          </section>
        ))
      )}
      {adding ? <AddRuleDialog onClose={() => setAdding(false)} admin={admin} /> : null}
    </div>
  );
}

// ---- assets (W09-30) ----

const ASSET_FILTERS: { id: string; label: string; kind?: string; banned?: boolean }[] = [
  { id: 'all', label: 'All' },
  { id: 'music', label: 'Music', kind: 'music' },
  { id: 'sfx', label: 'SFX', kind: 'sfx' },
  { id: 'overlay', label: 'Overlays', kind: 'overlay' },
  { id: 'logo', label: 'Logos', kind: 'logo' },
  { id: 'font', label: 'Fonts', kind: 'font' },
  { id: 'image', label: 'Images', kind: 'image' },
  { id: 'broll', label: 'B-roll', kind: 'broll' },
  { id: 'banned', label: 'Banned', banned: true },
];
const ASSET_KINDS = ['music', 'sfx', 'overlay', 'logo', 'font', 'image', 'broll', 'other'];

export function sizeText(n: number): string {
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1 << 10) return `${Math.round(n / (1 << 10))} KB`;
  return `${n} bytes`;
}

export function durationText(s: number | null | undefined): string | null {
  if (s == null) return null;
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return m ? `${m}:${String(r).padStart(2, '0')}` : `${Math.round(s * 10) / 10} s`;
}

function assetItem(a: Asset): MediaItem {
  const chips = [durationText(a.duration_s), sizeText(a.size_bytes), a.state !== 'active' ? statusLabel(a.state) : null, a.used_in.length ? `Used in ${a.used_in.length}` : null].filter(
    (x): x is string => !!x,
  );
  const visual = a.kind === 'image' || a.kind === 'logo' || a.kind === 'overlay';
  return {
    id: a.id,
    kind: a.kind === 'music' || a.kind === 'sfx' ? 'audio' : visual ? 'photo' : a.kind === 'broll' ? 'video' : 'other',
    title: a.name,
    thumb: a.preview_url ?? (visual ? (a.url ?? undefined) : undefined),
    caption: a.license ?? (a.source ? `Source: ${a.source}` : undefined),
    chips,
    badge: a.banned ? { label: 'Banned', tone: 'err' } : a.state === 'failed' ? { label: 'Failed', tone: 'err' } : a.state === 'processing' ? { label: 'Processing', tone: 'accent' } : undefined,
  };
}

export function AssetsTab() {
  const qc = useQueryClient();
  const { role } = useStudioRole();
  const [filter, setFilter] = React.useState('all');
  const [query, setQuery] = React.useState('');
  const f = ASSET_FILTERS.find((x) => x.id === filter)!;
  const q = useQuery(assetsQuery({ kind: f.kind, banned: f.banned ?? (filter === 'all' ? undefined : false) }));
  const [open, setOpen] = React.useState<Asset | null>(null);
  const manager = atLeast(role, 'manager');
  const upload = async (files: File[]) => {
    for (const file of files) {
      try {
        const done = await uploadFile(file, 'asset');
        if (!done.asset) await createAsset({ upload_id: done.upload.id, kind: f.kind ?? 'other', name: file.name, tags: [] });
      } catch (e) {
        toast({ title: messageOf(e), tone: 'err' });
      }
    }
    void qc.invalidateQueries({ queryKey: studioKeys.all });
  };
  const term = query.trim().toLowerCase();
  const items = (q.data?.items ?? []).filter((a) => !term || a.name.toLowerCase().includes(term) || a.tags.some((t) => t.toLowerCase().includes(term)));
  return (
    <div className="flex flex-col gap-4" data-testid="assets-tab" data-layout="studio-library.assets" data-region="studio.library.assets">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Asset kinds" data-testid="asset-filters">
          {ASSET_FILTERS.map((x) => (
            <Chip key={x.id} size="compact" pressed={filter === x.id} onPressedChange={() => setFilter(x.id)}>
              {x.label}
            </Chip>
          ))}
        </div>
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search assets" aria-label="Search assets" className="ms-auto w-56" data-testid="asset-search" />
      </div>
      {q.isPending ? (
        <Skeleton lines={3} />
      ) : q.error ? (
        <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        // The kit drop zone (L-W09-6) heads the library; the whole library section takes drops. Members can't add.
        <MediaLibrary
          label="Assets"
          items={items.map(assetItem)}
          onOpen={(it) => setOpen(items.find((a) => a.id === it.id) ?? null)}
          columns={5}
          emptyText={filter === 'banned' ? 'Nothing is banned.' : 'No assets yet.'}
          onDropFiles={manager ? (files) => void upload(files) : undefined}
          dropLabel="Drop music, sound effects, overlays, logos, fonts, images or B-roll here, or click to choose"
          accept="audio/*,video/*,image/*,.ttf,.otf,.woff,.woff2"
        />
      )}
      {open ? <AssetDialog asset={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

/** One asset (W09-30): its license, source and link, preview, length and size, state, where it was used; rename, retag, move, ban. */
function AssetDialog({ asset: a, onClose }: { asset: Asset; onClose: () => void }) {
  const qc = useQueryClient();
  const { role } = useStudioRole();
  const admin = atLeast(role, 'admin');
  const [name, setName] = React.useState(a.name);
  const [tags, setTags] = React.useState(a.tags.join(', '));
  const [kind, setKind] = React.useState(a.kind);
  const [banning, setBanning] = React.useState(false);
  const [scope, setScope] = React.useState<'one' | 'tag'>('one');
  const run = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast({ title: done, tone: 'ok' });
      onClose();
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  const save = () =>
    run(
      () =>
        patchAsset(a.id, {
          name: name.trim() !== a.name ? name.trim() : undefined,
          kind: kind !== a.kind ? kind : undefined,
          tags:
            tags !== a.tags.join(', ')
              ? tags
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean)
              : undefined,
        }),
      'Saved',
    );
  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent data-testid="asset-dialog" data-asset={a.id}>
        <DialogHeader>
          <DialogTitle>{a.name}</DialogTitle>
          <DialogDescription>
            {a.kind} · {sizeText(a.size_bytes)}
            {a.duration_s != null ? ` · ${durationText(a.duration_s)}` : ''}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          {a.preview_url ? <img src={a.preview_url} alt="" className="max-h-40 self-start rounded-[8px] object-contain" /> : <Muted>No preview</Muted>}
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]" data-testid="asset-facts">
            <dt className="text-g-muted">License</dt>
            <dd className="m-0 text-g-ink" data-testid="asset-license">
              {a.license ?? 'Not given'}
            </dd>
            <dt className="text-g-muted">Source</dt>
            <dd className="m-0 text-g-ink" data-testid="asset-source">
              {a.source ?? 'Not given'}
              {a.source_url ? (
                <>
                  {' · '}
                  <a href={a.source_url} target="_blank" rel="noreferrer" className="text-g-accent">
                    {a.source_url}
                  </a>
                </>
              ) : null}
            </dd>
            <dt className="text-g-muted">State</dt>
            <dd className="m-0 text-g-ink">{a.banned ? `Banned${a.ban_reason ? `: ${a.ban_reason}` : ''}` : statusLabel(a.state)}</dd>
            <dt className="text-g-muted">Used in</dt>
            <dd className="m-0 text-g-ink" data-testid="asset-used">
              {a.used_in.length ? `${a.used_in.length} ${a.used_in.length === 1 ? 'edit' : 'edits'}` : 'Not used yet'}
            </dd>
          </dl>
          {admin ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel>Name</FieldLabel>
                <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
              </Field>
              <Field>
                <FieldLabel>Kind</FieldLabel>
                <Select value={kind} onValueChange={(v) => setKind(String(v))} items={ASSET_KINDS.map((k) => ({ value: k, label: k }))}>
                  <SelectTrigger aria-label="Move to">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ASSET_KINDS.map((k) => (
                      <SelectItem key={k} value={k}>
                        {k}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field className="sm:col-span-2">
                <FieldLabel>Tags</FieldLabel>
                <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="night, lofi" />
              </Field>
            </div>
          ) : null}
        </DialogBody>
        {admin ? (
          <DialogFooter>
            {a.banned ? (
              <Button variant="ghost" onClick={() => void run(() => unbanAsset(a.id), 'Unbanned')}>
                Unban
              </Button>
            ) : (
              <Button variant="ghost" onClick={() => setBanning(true)}>
                Ban
              </Button>
            )}
            <Button variant="primary" onClick={() => void save()}>
              Save
            </Button>
          </DialogFooter>
        ) : null}
        <AlertDialog open={banning} onOpenChange={setBanning} tone="danger">
          <AlertDialogContent data-testid="ban-dialog">
            <AlertDialogHeader>
              <AlertDialogTitle>Ban {a.name}?</AlertDialogTitle>
              <AlertDialogDescription>A banned asset is never sent to an edit again.</AlertDialogDescription>
            </AlertDialogHeader>
            <RadioGroup value={scope} onValueChange={(v) => setScope(v as 'one' | 'tag')} aria-label="Ban scope">
              <RadioGroupItem value="one">This one</RadioGroupItem>
              {a.tags[0] ? <RadioGroupItem value="tag">Everything tagged {a.tags[0]}, plus a universal rule</RadioGroupItem> : null}
            </RadioGroup>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction onAction={() => run(() => banAsset(a.id, { scope, tag: scope === 'tag' ? a.tags[0] : undefined, add_rule: scope === 'tag' }), 'Banned')}>Ban</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
