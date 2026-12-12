import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { CodeBlock } from '@/components/ui/code-block';
import { ErrorLine } from '@/components/ui/error-line';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Muted, P } from '@/components/ui/typography';
import { readQuery } from './api';

/** Content that reads better as code (JSON, CSV). */
function looksLikeCode(text: string): string | null {
  const t = text.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) return 'json';
  const lines = t.split('\n');
  if (lines.length > 2 && lines.every((l) => l.split(',').length === lines[0].split(',').length && lines[0].includes(','))) return 'csv';
  return null;
}

/**
 * The preview sheet (M07 §3.3, §3.4): one brain item read through
 * /brain/read?tier=full, with the tier OE served said plainly when it fell
 * back. Opened from the Files tab, Ask's sources and chips, and Cmd K.
 */
export function BrainPreviewSheet({ uri, title, onClose }: { uri: string | null; title?: string; onClose: () => void }) {
  const q = useQuery({ ...readQuery(uri ?? '', 'full'), enabled: !!uri });
  const r = q.data;
  const lang = r ? looksLikeCode(r.content) : null;
  return (
    <Sheet open={!!uri} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <SheetContent size={520} data-testid="brain-preview">
        <SheetHeader>
          <SheetTitle>{r?.title ?? title ?? 'Brain item'}</SheetTitle>
          <SheetDescription>{uri}</SheetDescription>
          {r ? (
            <span className="flex flex-wrap gap-1.5">
              {r.genre ? <Badge variant="outline">{r.genre}</Badge> : null}
              {r.node ? <Badge variant="outline">{r.node}</Badge> : null}
              {r.served_tier !== r.requested_tier ? <Badge tone="warn" variant="outline">Served {r.served_tier}</Badge> : null}
            </span>
          ) : null}
        </SheetHeader>
        <SheetBody>
          {q.isPending && uri ? (
            <div className="flex flex-col gap-2">
              <Skeleton lines={6} />
            </div>
          ) : q.isError ? (
            <ErrorLine align="start">{q.error instanceof Error ? q.error.message : 'The item could not be read.'}</ErrorLine>
          ) : r ? (
            r.content.trim() ? (
              lang ? (
                <CodeBlock code={r.content} language={lang} wrap maxHeight={640} />
              ) : (
                <P className="m-0 whitespace-pre-wrap" data-testid="brain-preview-content">
                  {r.content}
                </P>
              )
            ) : (
              <Muted>This item has no text at the full tier.</Muted>
            )
          ) : null}
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}
