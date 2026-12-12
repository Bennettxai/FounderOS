import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { AspectRatio } from '@/components/ui/aspect-ratio';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui/toast';
import { Muted } from '@/components/ui/typography';
import { useScreenContext } from '@/modules/agents/public';
import { SetupLink } from '@/modules/connections/public';
import { StudioError, forkStyle, rejectStyleVersion, reviseStyle, styleAction, styleQuery, studioKeys, unrejectStyleVersion, type StyleVersion } from '../api';
import { clock } from '../model';
import { StudioPlayer } from '../player';
import { StudioErrorLine, atLeast, messageOf, useConfirmGate, useStudioRole, useStudioStatus } from '../states';
import { STATUS_TONE, statusLabel } from './tabs';

type Media = { src: string | null; poster: string | null; label: string };

/**
 * The style page (W09-29): name, status and "Version N"; the description; a
 * 360 px portrait demo player on the left with Notes on the right; each
 * version with its own poster, loop and picker, its pinned skill version,
 * gate report, and rejected or approved time; the lineage line.
 */
export function StylePage({ id }: { id: string }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const q = useQuery(styleQuery(id));
  const status = useStudioStatus();
  const { role } = useStudioRole();
  const admin = atLeast(role, 'admin');
  const manager = atLeast(role, 'manager');
  const gate = useConfirmGate();
  const [t, setT] = React.useState(0);
  const [media, setMedia] = React.useState<Media | null>(null);
  const [notes, setNotes] = React.useState<{ at_ms: number; body: string }[]>([]);
  const [note, setNote] = React.useState('');
  const [ask, setAsk] = React.useState('');
  const [reject, setReject] = React.useState<Record<number, string>>({});
  useScreenContext({ title: q.data ? `Style: ${q.data.name}` : 'Style' });
  const warned = React.useRef(false);
  React.useEffect(() => {
    if (q.error instanceof StudioError && q.error.status === 404 && !warned.current) {
      warned.current = true;
      toast({ title: 'That no longer exists', tone: 'warn' });
      void navigate({ to: '/studio/library', search: { tab: 'styles' } as never, replace: true });
    }
  }, [q.error, navigate]);
  const run = async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast({ title: done, tone: 'ok' });
    } catch (e) {
      toast({ title: messageOf(e), tone: 'err' });
    } finally {
      void qc.invalidateQueries({ queryKey: studioKeys.all });
    }
  };
  if (q.isPending) return <Skeleton lines={6} />;
  if (q.error) return <StudioErrorLine error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const versions = [...(s.versions ?? [])].sort((a, b) => b.number - a.number);
  const latest = versions.find((v) => !v.rejected) ?? versions[0];
  const shown: Media = media ?? { src: latest?.demo_url ?? s.loop_url ?? null, poster: latest?.poster_url ?? s.poster_url ?? null, label: latest ? `v${latest.number} demo` : 'Card loop' };
  const driveReady = status.ready('google_drive');
  const linkedDemo = !!latest?.demo_linked && !media;
  return (
    <div className="flex flex-col gap-5" data-testid="style-page" data-status={s.status}>
      <Button size="sm" variant="ghost" className="self-start" render={<Link to="/studio/library" search={{ tab: 'styles' } as never} />}>
        <ArrowLeft /> Styles
      </Button>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="m-0 text-section font-light text-g-ink">{s.name}</h2>
          <Badge tone={STATUS_TONE[s.status] ?? 'neutral'} data-testid="style-status">
            {statusLabel(s.status)}
          </Badge>
          <Badge variant="outline" data-testid="style-version-label">
            Version {s.version}
          </Badge>
          {s.imported ? (
            <Badge variant="outline" data-testid="style-imported">
              From GladOS
            </Badge>
          ) : null}
          {s.family ? <Muted>{s.variant ? `${s.family} · variant ${s.variant}` : s.family}</Muted> : null}
        </div>
        {s.forked_from ? (
          <Muted data-testid="style-lineage">
            Forked from{' '}
            <Link to="/studio/library/styles/$id" params={{ id: s.forked_from.style_id }} className="text-g-accent">
              {s.forked_from.name ?? 'its parent'}
            </Link>{' '}
            v{s.forked_from.version}
          </Muted>
        ) : null}
        {s.description ? <p className="m-0 max-w-[70ch] text-body text-g-muted">{s.description}</p> : null}
        <Muted>
          {s.format} · skills {s.skills.map((k) => `${k.slug} ${k.version.slice(0, 7)}`).join(', ') || 'none'}
          {s.skill_branch ? ` · branch ${s.skill_branch}` : ''}
          {s.promoted_at ? ` · promoted ${s.promoted_at.slice(0, 10)}${s.promote_note ? `: ${s.promote_note}` : ''}` : ''}
        </Muted>
      </div>
      <div className="flex flex-wrap items-start gap-6">
        <div className="w-[360px] max-w-full flex-none" data-layout="studio-library.player" data-region="studio.style.player" data-testid="style-player">
          {linkedDemo && !driveReady ? (
            <Card padding="md" className="flex flex-col items-start gap-2" data-testid="linked-final">
              <Badge variant="outline">Not configured</Badge>
              <Muted>This demo is linked to Google Drive. It plays once Google is connected.</Muted>
              <SetupLink slug="googledrive" />
            </Card>
          ) : shown.src || shown.poster ? (
            <StudioPlayer src={shown.src ?? undefined} poster={shown.poster ?? undefined} ratio={9 / 16} onTime={setT} label={`${s.name} ${shown.label}`} />
          ) : (
            <Card padding="md" data-testid="style-no-media">
              <AspectRatio ratio={9 / 16}>
                <Muted className="grid h-full place-items-center">No preview</Muted>
              </AspectRatio>
            </Card>
          )}
          {media ? (
            <Button size="sm" variant="ghost" onClick={() => setMedia(null)}>
              Back to the demo
            </Button>
          ) : null}
        </div>
        <div className="flex min-w-[280px] flex-1 flex-col gap-3" data-layout="studio-library.notes" data-region="studio.style.notes" data-testid="style-notes">
          <Card padding="md" className="flex flex-col gap-2">
            <span className="text-cap uppercase tracking-wider text-g-muted">Notes</span>
            {s.notes ? <p className="m-0 whitespace-pre-wrap text-[13px] text-g-ink">{s.notes}</p> : <Muted>No notes on this style.</Muted>}
          </Card>
          {manager && latest ? (
            <Card padding="md" className="flex flex-col gap-2" data-testid="style-revise">
              <div className="flex gap-2">
                <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={`Note at ${clock(t)}`} aria-label={`Demo note at ${clock(t)}`} />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!note.trim()}
                  onClick={() => {
                    setNotes((n) => [...n, { at_ms: Math.round(t), body: note.trim() }]);
                    setNote('');
                  }}
                >
                  Add
                </Button>
              </div>
              {notes.map((n, i) => (
                <Muted key={i}>
                  {clock(n.at_ms)} {n.body}
                </Muted>
              ))}
              <Textarea value={ask} onChange={(e) => setAsk(e.target.value)} maxLength={2000} autosize placeholder="What to change" aria-label="Ask for the revision" />
              <Button
                size="sm"
                className="self-start"
                disabled={!ask.trim() && !notes.length}
                onClick={() =>
                  void gate
                    .run((confirm) => reviseStyle(s.id, { version: s.version, ask: ask.trim(), notes, confirm }), 'Send for revision')
                    .then(
                      (r) => r && (toast({ title: 'Sent for revision', tone: 'ok' }), setNotes([]), setAsk('')),
                      (e) => toast({ title: messageOf(e), tone: 'err' }),
                    )
                }
              >
                Send for revision
              </Button>
            </Card>
          ) : null}
          {admin ? (
            <div className="flex flex-wrap gap-2">
              {s.status === 'review' ? (
                <Button size="sm" variant="primary" onClick={() => void run(() => styleAction(s.id, 'approve', { version: s.version }), 'Style approved')} data-testid="approve-style">
                  Approve
                </Button>
              ) : null}
              {s.status === 'ready' ? (
                <Button size="sm" variant="ghost" onClick={() => void run(() => forkStyle(s.id, `${s.name} variant`, s.version), 'Forked')} data-testid="fork-style">
                  Fork a variant
                </Button>
              ) : null}
              {s.status === 'archived' ? (
                <Button size="sm" variant="ghost" onClick={() => void run(() => styleAction(s.id, 'restore'), 'Restored')}>
                  Restore
                </Button>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => void run(() => styleAction(s.id, 'archive'), 'Archived')}>
                  Archive
                </Button>
              )}
            </div>
          ) : null}
        </div>
      </div>
      <section className="flex flex-col gap-3" aria-label="Versions" data-testid="style-versions">
        <h3 className="m-0 text-cap font-normal uppercase tracking-wider text-g-muted">Versions</h3>
        {versions.length ? (
          versions.map((v) => (
            <VersionCard
              key={v.number}
              v={v}
              admin={admin}
              play={(m) => setMedia(m)}
              reject={reject[v.number] ?? ''}
              onReject={(x) => setReject((r) => ({ ...r, [v.number]: x }))}
              doReject={() =>
                void run(
                  () =>
                    rejectStyleVersion(
                      s.id,
                      v.number,
                      (reject[v.number] ?? '')
                        .split('\n')
                        .map((l) => l.trim())
                        .filter(Boolean)
                        .slice(0, 20),
                    ),
                  'Rejected: the lines are style rules now',
                ).then(() => setReject((r) => ({ ...r, [v.number]: '' })))
              }
              doUnreject={() => void run(() => unrejectStyleVersion(s.id, v.number), 'Unrejected')}
            />
          ))
        ) : (
          <Muted>No versions yet. A trained style's demo lands here for review.</Muted>
        )}
      </section>
      {s.sources?.length ? (
        <section className="flex flex-col gap-2" aria-label="Training sources" data-testid="style-sources">
          <h3 className="m-0 text-cap font-normal uppercase tracking-wider text-g-muted">Training sources</h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Source</TableHead>
                <TableHead>Trim</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Added in</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.sources.map((src) => (
                <TableRow key={src.id} data-testid="style-source" data-linked={src.linked ? '' : undefined}>
                  <TableCell className="max-w-72 truncate">
                    {src.url ?? (src.linked ? 'A Final on Google Drive' : src.edit_id ? 'An edit' : 'An upload')}
                    {src.linked && !driveReady ? (
                      <span className="ms-2 inline-flex items-center gap-2" data-testid="source-not-configured">
                        <Badge size="xs" variant="outline">
                          Not configured
                        </Badge>
                        <SetupLink slug="googledrive" />
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell>{src.in_s != null && src.out_s != null ? `${clock(src.in_s * 1000)} to ${clock(src.out_s * 1000)}` : 'Whole clip'}</TableCell>
                  <TableCell>
                    {src.state}
                    {src.error ? <span className="block text-faint text-g-err">{src.error}</span> : null}
                  </TableCell>
                  <TableCell>{src.version_added != null ? `v${src.version_added}` : 'Not recorded'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}
      {gate.dialog}
    </div>
  );
}

function gateRows(r: unknown): [string, string][] {
  if (!r || typeof r !== 'object') return [];
  const g = (r as { gates?: { name: string; ok: boolean; measured?: string | null }[] }).gates;
  if (Array.isArray(g)) return g.map((x) => [x.name, `${x.ok ? 'Passed' : 'Failed'}${x.measured ? ` (${x.measured})` : ''}`]);
  return Object.entries(r as Record<string, unknown>).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]);
}

function VersionCard({
  v,
  admin,
  play,
  reject,
  onReject,
  doReject,
  doUnreject,
}: {
  v: StyleVersion;
  admin: boolean;
  play: (m: Media) => void;
  reject: string;
  onReject: (x: string) => void;
  doReject: () => void;
  doUnreject: () => void;
}) {
  const rows = gateRows(v.gate_report);
  return (
    <Card padding="sm" className="flex flex-wrap gap-4" data-testid="style-version" data-version={v.number} data-rejected={v.rejected ? '' : undefined}>
      <div className="w-24 flex-none">
        <AspectRatio ratio={9 / 16}>
          {v.poster_url ? (
            <img src={v.poster_url} alt={`v${v.number} poster`} className="size-full rounded-[6px] object-cover" />
          ) : (
            <Muted className="grid h-full place-items-center">No preview</Muted>
          )}
        </AspectRatio>
      </div>
      <div className="flex min-w-[240px] flex-1 flex-col gap-2">
        <span className="text-[13px] text-g-ink">
          v{v.number} · {v.created_at.slice(0, 10)}
          {v.rejected ? ` · rejected${v.rejected_at ? ` ${v.rejected_at.slice(0, 10)}` : ''}` : ''}
          {v.approved_at ? ` · approved ${v.approved_at.slice(0, 10)}` : ''}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {v.demo_url ? (
            <Button size="sm" variant="outline" onClick={() => play({ src: v.demo_url, poster: v.poster_url, label: `v${v.number} demo` })}>
              Demo
            </Button>
          ) : null}
          {v.loop_url ? (
            <Button size="sm" variant="outline" onClick={() => play({ src: v.loop_url, poster: v.poster_url, label: `v${v.number} loop` })} data-testid="version-loop">
              Loop
            </Button>
          ) : null}
          {v.picker_url ? (
            <Button size="sm" variant="outline" onClick={() => play({ src: v.picker_url, poster: v.poster_url, label: `v${v.number} picker` })} data-testid="version-picker">
              Picker
            </Button>
          ) : null}
          {v.skill_version ? (
            <Badge size="xs" variant="outline" className="font-mono" data-testid="version-skill">
              skill {v.skill_version}
            </Badge>
          ) : null}
        </div>
        {rows.length ? (
          <ItemGroup data-testid="version-gates">
            {rows.map(([k, val]) => (
              <Item key={k} size="sm">
                <ItemContent>
                  <ItemTitle>{k}</ItemTitle>
                  <ItemDescription>{val}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        ) : null}
        {v.reject_lines.map((l) => (
          <Muted key={l}>{l}</Muted>
        ))}
        {admin && v.rejected ? (
          <Button size="sm" variant="ghost" className="self-start" onClick={doUnreject}>
            Unreject
          </Button>
        ) : null}
        {admin && !v.rejected ? (
          <Field>
            <FieldLabel>Reject with lines (one per line; each becomes a style rule)</FieldLabel>
            <Textarea value={reject} onChange={(e) => onReject(e.target.value)} autosize aria-label={`Reject v${v.number} lines`} />
            <Button size="sm" variant="danger" className="self-start" disabled={!reject.trim()} onClick={doReject} data-testid="reject-version">
              Reject v{v.number}
            </Button>
          </Field>
        ) : null}
      </div>
    </Card>
  );
}
