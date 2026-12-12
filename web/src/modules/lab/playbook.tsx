import { Badge } from '@/components/ui/badge';
import { Card, CardTitle } from '@/components/ui/card';
import { DriverBars } from '@/components/ui/driver-bars';
import { Item, ItemContent, ItemGroup, ItemTitle } from '@/components/ui/item';
import { PillNav } from '@/components/ui/pill-nav';
import { Radar } from '@/components/ui/radar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { StackedBar } from '@/components/ui/stacked-bar';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Muted } from '@/components/ui/typography';
import type { PlaybookView } from './api';
import { LabPage, NumStat, NumText } from './common';
import { useLabNav } from './nav';
import { pageFilters, type LabSearch } from './search';
import { notConfigured, NotConfiguredNote } from './sections';

/** A lift's row name: the feature and its level (a word, not a number). */
const liftName = ({ feature, value }: { feature: string; value: string }) => `${feature}: ${value}`;

/** The family gate inside a card (W10-17): what it needs and when it is likely ready (GateEta). */
function GateNote({ gate }: { gate: NonNullable<PlaybookView['gate']> }) {
  return (
    <div data-testid="playbook-gate" className="flex flex-col gap-1">
      <span className="text-body text-g-ink">Not enough breakouts for a profile yet</span>
      <Muted>{gate.text}</Muted>
      {gate.eta ? (
        <Badge size="xs" variant="outline" className="self-start" data-testid="gate-eta">
          {`Ready about ${gate.eta}`}
        </Badge>
      ) : null}
    </div>
  );
}

function Region({ v, id, layout, testid, title, className, children }: { v: PlaybookView; id: string; layout: string; testid: string; title: React.ReactNode; className?: string; children: React.ReactNode }) {
  const slug = notConfigured(v, id);
  return (
    <Card data-layout={layout} data-testid={testid} className={['flex min-w-0 flex-col gap-3', className].filter(Boolean).join(' ')}>
      <CardTitle>{title}</CardTitle>
      {slug ? <NotConfiguredNote slug={slug} /> : <div data-depends="apify" className="flex min-w-0 flex-col gap-3">{children}</div>}
    </Card>
  );
}

/** Playbook (W10-17, §5.4.3): families; beat shape | pace; what lifts breakouts; your DNA | the gaps; script rules. */
function Playbook({ v }: { v: PlaybookView }) {
  const { go } = useLabNav();
  const pick = (format: string | undefined) => go({ format }, { replace: true });
  const gate = v.gate;
  const familiesNc = notConfigured(v, 'families');
  return (
    <div className="lab-body" data-testid="lab-playbook">
      <div data-layout="lab-playbook.families" className="flex min-w-0 flex-wrap items-center gap-3" data-testid="playbook-families">
        {familiesNc ? (
          <NotConfiguredNote slug={familiesNc} />
        ) : v.families.length === 0 ? (
          <Muted>No format family has a breakout yet.</Muted>
        ) : v.families.length <= 5 ? (
          <PillNav label="Format family" items={v.families.map((f) => ({ id: f.id, label: f.label }))} activeId={v.family ?? ''} onSelect={(id) => pick(id)} />
        ) : (
          <Select items={v.families.map((f) => ({ value: f.id, label: f.label }))} value={v.family ?? ''} onValueChange={(x: unknown) => typeof x === 'string' && pick(x)}>
            <SelectTrigger aria-label="Format family" className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {v.families.map((f) => (
                <SelectItem key={f.id} value={f.id}>
                  {f.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      <div className="lab-two-one">
        <Region v={v} id="beats" layout="lab-playbook.beats" testid="beat-shape" title="Beat shape">
          {v.beats ? (
            <div className="lab-chart-box">
              <StackedBar
              label="Share of duration per beat"
              x="who"
              normalized
              horizontal
              series={v.beats.labels.map((l, i) => ({ key: `b${i}`, label: l }))}
              data={[
                { who: 'Breakouts', ...Object.fromEntries(v.beats.breakouts.map((x, i) => [`b${i}`, x])) },
                { who: 'Yours', ...Object.fromEntries(v.beats.yours.map((x, i) => [`b${i}`, x])) },
              ]}
              />
            </div>
          ) : (
            <Muted>Pick a format family with a breakout to see its beats.</Muted>
          )}
        </Region>
        <Region v={v} id="beats" layout="lab-playbook.pace" testid="pace" title="Pace and length">
          {v.beats ? (
            <div className="grid grid-cols-2 gap-3">
              <NumStat label="Breakouts, words a minute" num={v.beats.wpm.breakouts} source="Content Lab analysis" />
              <NumStat label="Yours, words a minute" num={v.beats.wpm.yours} source="Content Lab analysis" />
              <NumStat label="Breakouts, length" num={v.beats.duration.breakouts} source="Content Lab analysis" />
              <NumStat label="Yours, length" num={v.beats.duration.yours} source="Content Lab analysis" />
            </div>
          ) : (
            <Muted>No family picked.</Muted>
          )}
        </Region>
      </div>
      <Region v={v} id="lifts" layout="lab-playbook.lifts" testid="lifts" title="What lifts breakouts">
        {gate ? (
          <GateNote gate={gate} />
        ) : v.family ? (
          <>
            <DriverBars
              label="Lift against controls, 90% interval"
              rows={v.lifts.map((l) => ({ id: liftName(l), label: liftName(l), value: l.log_lift, interval: [l.log_lo, l.log_hi] as const, display: l.lift.text, end: l.confirmed ? <Badge size="xs" tone="ok">Confirmed</Badge> : undefined }))}
              emptyText="No feature passed the check yet."
            />
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Feature</TableHead>
                  <TableHead>Lift</TableHead>
                  <TableHead>Cases</TableHead>
                  <TableHead>Controls</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {v.lifts.map((l) => (
                  <TableRow key={liftName(l)} data-testid="lift-row">
                    <TableCell>{liftName(l)}</TableCell>
                    <TableCell>
                      <NumText num={l.lift} />
                    </TableCell>
                    <TableCell>{String(l.cases)}</TableCell>
                    <TableCell>{String(l.controls)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {v.hidden_line ? <Muted data-testid="hidden-line">{v.hidden_line}</Muted> : null}
          </>
        ) : (
          <Muted>No family picked.</Muted>
        )}
      </Region>
      <div className="lab-two">
        <Region v={v} id="dna" layout="lab-playbook.dna" testid="dna" title="Your DNA">
          {gate ? (
            <GateNote gate={gate} />
          ) : v.dna ? (
            <Radar
              label="Your profile against the breakout profile"
              axes={v.dna.axes.map((a) => ({ id: a, label: a }))}
              layers={[
                { id: 'yours', label: 'Yours', values: v.dna.yours },
                { id: 'breakouts', label: 'Breakouts', values: v.dna.breakouts },
              ]}
            />
          ) : (
            <Muted>Your profile appears once your own posts in this family are analysed.</Muted>
          )}
        </Region>
        <Region v={v} id="dna" layout="lab-playbook.gaps" testid="gaps" title="The gaps">
          {gate ? (
            <GateNote gate={gate} />
          ) : v.dna && v.dna.gaps.length ? (
            <ItemGroup>
              {v.dna.gaps.map((g) => (
                <Item key={g} size="sm">
                  <ItemContent>
                    <ItemTitle>{g}</ItemTitle>
                  </ItemContent>
                </Item>
              ))}
            </ItemGroup>
          ) : (
            <Muted>No gap between your posts and the breakouts stands out yet.</Muted>
          )}
        </Region>
      </div>
      <Region v={v} id="rules" layout="lab-playbook.rules" testid="script-rules" title="Script rules">
        {gate ? (
          <GateNote gate={gate} />
        ) : v.rules.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rule</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Your data agrees?</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {v.rules.map((r) => (
                <TableRow key={r.rule}>
                  <TableCell>{r.rule}</TableCell>
                  <TableCell>{r.source}</TableCell>
                  <TableCell>
                    <Badge size="xs">{r.agrees}</Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <Muted>Script rules appear once the rule pack has graded your own posts.</Muted>
        )}
      </Region>
    </div>
  );
}

function PlaybookSkeleton() {
  return (
    <div className="lab-body">
      <Skeleton className="h-10 w-96" />
      <div className="lab-two-one">
        <Skeleton shape="card" className="h-52" />
        <Skeleton shape="card" className="h-52" />
      </div>
      <Skeleton shape="card" className="h-64" />
    </div>
  );
}

export function PlaybookScreen({ search }: { search: LabSearch }) {
  return (
    <LabPage name="playbook" filters={pageFilters(search, ['format'])} title="Content Lab: Playbook" skeleton={<PlaybookSkeleton />}>
      {(v) => <Playbook v={v} />}
    </LabPage>
  );
}
