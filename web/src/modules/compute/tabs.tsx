import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { FileTree, type TreeNode } from '@/components/ui/file-tree';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { TimelineStrip, type TimelineMarker } from '@/components/ui/timeline-strip';
import { Muted, Small } from '@/components/ui/typography';
import { computeKeys, downloadFile, filesQuery, uploadFile, type ComputerDetail, type FileEntry, type HistoryItem } from './api';
import { ago } from './format';
import { useFiles, useHistory } from './hooks';

const ACTION_WORD: Record<string, string> = {
  create: 'Made', start: 'Started', stop: 'Stopped', restart: 'Restarted', pause: 'Paused', resume: 'Resumed', extend: 'Extended',
  resize: 'Resized', delete: 'Deleted', wake: 'Woken', sleep: 'Put to sleep', keepalive: 'Kept alive',
};

function what(it: HistoryItem): string {
  if (it.type === 'status') return `Status: ${it.to_text ?? it.to ?? 'changed'}`;
  return `${ACTION_WORD[it.action ?? ''] ?? it.action ?? 'Action'}${it.state === 'failed' ? ' (failed)' : it.state === 'done' ? '' : ` (${it.state})`}`;
}

function who(it: HistoryItem): string {
  if (it.type === 'status') return it.source === 'heartbeat' ? 'The watcher' : it.source === 'action' ? 'An action' : 'FounderOS Compute';
  return it.actor?.label ?? 'FounderOS';
}

/** Activity (§3.2, P6): status changes and actions with who, when, the result and the provider's reason. */
export function ActivityTab({ c }: { c: ComputerDetail }) {
  const q = useHistory(c.id);
  if (q.isLoading) return <Skeleton shape="input" />;
  if (q.isError) return <ErrorLine align="start">{q.error.message}</ErrorLine>;
  const items = q.data?.items ?? [];
  if (!items.length) {
    return (
      <Empty data-testid="activity-empty">
        <EmptyHeader>
          <EmptyTitle>Nothing has happened yet</EmptyTitle>
          <EmptyDescription>Status changes and actions show here as they happen.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const times = items.map((i) => Date.parse(i.at));
  const first = Math.min(...times);
  const last = Math.max(...times, first + 60_000);
  const markers: TimelineMarker[] = items.map((i) => ({
    id: i.id,
    at: (Date.parse(i.at) - first) / 1000,
    tone: i.state === 'failed' || i.to === 'error' ? 'err' : i.type === 'action' ? 'accent' : 'ok',
    label: `${what(i)}, ${new Date(i.at).toLocaleString()}`,
  }));
  return (
    <div className="flex flex-col gap-4" data-testid="activity">
      <TimelineStrip label="Status changes and actions" duration={(last - first) / 1000} markers={markers} />
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>What</TableHead>
            <TableHead>Who</TableHead>
            <TableHead>When</TableHead>
            <TableHead>Reason</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((i) => (
            <TableRow key={i.id} data-testid="activity-row">
              <TableCell>{what(i)}</TableCell>
              <TableCell>{who(i)}</TableCell>
              <TableCell>{ago(i.at) ? `${ago(i.at)} ago` : new Date(i.at).toLocaleString()}</TableCell>
              <TableCell>{i.error?.message ?? i.reason ?? (i.provider_status ? `Reported as ${i.provider_status}` : <Muted>None given</Muted>)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function node(f: FileEntry, children?: Record<string, FileEntry[]>, loading?: Set<string>): TreeNode {
  if (!f.is_dir) return { id: f.path, name: f.name, kind: 'file', badge: <Small>{f.size < 1024 ? `${f.size} B` : `${Math.round(f.size / 1024)} KB`}</Small> };
  const kids = children?.[f.path];
  return { id: f.path, name: f.name, kind: 'folder', loading: loading?.has(f.path), children: kids ? kids.map((k) => node(k, children, loading)) : [] };
}

/** Files (§3.2, P6, manager and up): browse /workspace, download, upload. */
export function FilesTab({ c }: { c: ComputerDetail }) {
  const qc = useQueryClient();
  const running = c.status === 'running';
  const root = useFiles(c.id, '/workspace', running);
  const [children, setChildren] = useState<Record<string, FileEntry[]>>({});
  const [loading, setLoading] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [upload, setUpload] = useState<{ name: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  if (!running) {
    return (
      <Empty data-testid="files-not-live">
        <EmptyHeader>
          <EmptyTitle>Files need it running</EmptyTitle>
          <EmptyDescription>This machine is {c.status_text.toLowerCase()}. Start it to browse /workspace.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const nodes = (root.data?.items ?? []).map((f) => node(f, children, loading));
  const isDir = new Map<string, boolean>();
  for (const f of [...(root.data?.items ?? []), ...Object.values(children).flat()]) isDir.set(f.path, f.is_dir);
  const selectedFile = selected && isDir.get(selected) === false ? selected : null;
  const dirOf = selected && isDir.get(selected) ? selected : '/workspace';
  return (
    <div className="flex flex-col gap-4" data-testid="files">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!selectedFile}
          data-testid="files-download"
          onClick={async () => {
            if (!selectedFile) return;
            setErr(null);
            try {
              const blob = await downloadFile(c.id, selectedFile);
              const a = document.createElement('a');
              a.href = URL.createObjectURL(blob);
              a.download = selectedFile.split('/').pop() ?? 'file';
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
            } catch (e) {
              setErr(e instanceof Error ? e.message : 'Downloading failed.');
            }
          }}
        >
          <Download /> Download
        </Button>
        <Button size="sm" variant="outline" onClick={() => input.current?.click()} data-testid="files-upload">
          <Upload /> Upload to {dirOf}
        </Button>
        <input
          ref={input}
          type="file"
          hidden
          data-testid="files-upload-input"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setErr(null);
            setUpload({ name: f.name });
            try {
              await uploadFile(c.id, `${dirOf}/${f.name}`, f);
              setChildren({});
              await qc.invalidateQueries({ queryKey: computeKeys.files(c.id, '/workspace') });
            } catch (er) {
              setErr(er instanceof Error ? er.message : 'Uploading failed.');
            } finally {
              setUpload(null);
            }
          }}
        />
      </div>
      {upload ? <Progress value={null} label={`Uploading ${upload.name}`} /> : null}
      {root.isLoading ? (
        <Skeleton shape="input" />
      ) : root.isError ? (
        <ErrorLine align="start">{root.error.message}</ErrorLine>
      ) : nodes.length === 0 ? (
        <Muted data-testid="files-empty">/workspace is empty.</Muted>
      ) : (
        <FileTree
          label="/workspace"
          nodes={nodes}
          selectedId={selected}
          onSelect={(n) => setSelected(n.id)}
          onExpand={async (n) => {
            if (n.kind !== 'folder' || children[n.id]) return;
            setLoading((s) => new Set(s).add(n.id));
            try {
              const r = await qc.fetchQuery(filesQuery(c.id, n.id));
              setChildren((m) => ({ ...m, [n.id]: r.items }));
            } catch (e) {
              setErr(e instanceof Error ? e.message : 'Listing failed.');
            } finally {
              setLoading((s) => {
                const x = new Set(s);
                x.delete(n.id);
                return x;
              });
            }
          }}
        />
      )}
      {err ? <ErrorLine live>{err}</ErrorLine> : null}
    </div>
  );
}

// Terminal: W13 replaced the line-mode tab with the IDE terminal (ide/terminal.tsx).
