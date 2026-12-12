import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { SearchInput } from '@/components/ui/input-group';
import { SheetBody, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Muted } from '@/components/ui/typography';
import { threadsQuery } from '../api';
import { ThreadRows } from '../landing';
import { StudioErrorLine } from '../states';

/** All threads (§3.16): search over titles and text, the About filter, the archived toggle. */
export function ThreadsSheet({ about }: { about?: string }) {
  const [q, setQ] = React.useState('');
  const [archived, setArchived] = React.useState(false);
  const res = useQuery(threadsQuery({ q: q.trim() || undefined, about, archived }));
  return (
    <>
      <SheetHeader>
        <SheetTitle>All threads</SheetTitle>
        <SheetDescription>{about ? 'Chats about this video' : 'Every Studio chat you have had'}</SheetDescription>
      </SheetHeader>
      <SheetBody className="flex flex-col gap-3" data-testid="threads-sheet">
        <div className="flex flex-wrap items-center gap-3">
          <SearchInput value={q} onValueChange={setQ} placeholder="Search titles and text" aria-label="Search chats" className="max-w-72" />
          <Switch checked={archived} onCheckedChange={setArchived} size="sm">
            Archived
          </Switch>
        </div>
        {res.isPending ? <Skeleton lines={3} /> : res.error ? <StudioErrorLine error={res.error} onRetry={() => void res.refetch()} /> : res.data.items.length ? <ThreadRows rows={res.data.items} /> : <Muted>No chats match.</Muted>}
      </SheetBody>
    </>
  );
}
