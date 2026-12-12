import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FileUp, Globe, Type } from 'lucide-react';
import { Attachment, AttachmentList } from '@/components/ui/attachment';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { brainKeys, ingestFiles, ingestText, ingestURL } from './api';

/** What the brain takes by upload (M07 §6.6). The server is the judge; this only filters the picker. */
export const UPLOAD_ACCEPT = '.md,.txt,.csv,.json,.html,.pdf,.mp3,.m4a,.wav,.png,.jpg,.jpeg,.webp';

function kindOf(name: string): 'image' | 'audio' | 'file' {
  if (/\.(png|jpe?g|webp)$/i.test(name)) return 'image';
  if (/\.(mp3|m4a|wav)$/i.test(name)) return 'audio';
  return 'file';
}

/**
 * Add to the brain (M07 §3.3): Upload files (multipart to Go, which stores
 * the originals and routes them), Add text, Add a website. A refusal shows
 * the server's own reason inline (too large, a type the brain doesn't take,
 * a private address).
 */
export function AddToBrain({ disabled, disabledReason }: { disabled?: boolean; disabledReason?: string }) {
  const qc = useQueryClient();
  const fileInput = React.useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = React.useState<File[]>([]);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const [dialog, setDialog] = React.useState<'text' | 'url' | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: brainKeys.all });

  const upload = async (files: File[]) => {
    if (!files.length) return;
    setUploadError(null);
    setUploading(files);
    try {
      await ingestFiles(files);
      refresh();
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : 'The upload failed.');
    } finally {
      setUploading([]);
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  return (
    <div className="flex flex-col items-end gap-2" data-fos-write>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={UPLOAD_ACCEPT}
          hidden
          data-testid="brain-upload-input"
          aria-label="Files to upload"
          onChange={(e) => void upload([...(e.target.files ?? [])])}
        />
        <Button size="sm" variant="outline" disabled={disabled} disabledReason={disabledReason} busy={uploading.length > 0} onClick={() => fileInput.current?.click()}>
          <FileUp /> Upload files
        </Button>
        <Button size="sm" variant="outline" disabled={disabled} disabledReason={disabledReason} onClick={() => setDialog('text')}>
          <Type /> Add text
        </Button>
        <Button size="sm" variant="outline" disabled={disabled} disabledReason={disabledReason} onClick={() => setDialog('url')}>
          <Globe /> Add a website
        </Button>
      </div>
      {uploading.length ? (
        <AttachmentList>
          {uploading.map((f) => (
            <Attachment key={f.name} name={f.name} size={f.size} kind={kindOf(f.name)} />
          ))}
        </AttachmentList>
      ) : null}
      {uploadError ? (
        <ErrorLine align="start" data-testid="brain-upload-error">
          {uploadError}
        </ErrorLine>
      ) : null}
      <AddTextDialog open={dialog === 'text'} onClose={() => setDialog(null)} onDone={refresh} />
      <AddWebsiteDialog open={dialog === 'url'} onClose={() => setDialog(null)} onDone={refresh} />
    </div>
  );
}

function AddTextDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent>{open ? <AddTextBody onClose={onClose} onDone={onDone} /> : null}</DialogContent>
    </Dialog>
  );
}

/** The form; mounted per open, so it starts blank each time. */
function AddTextBody({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = React.useState('');
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await ingestText(title.trim(), text);
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Adding the text failed.');
      onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Add text</DialogTitle>
        <DialogDescription>Paste a note, a policy or a transcript. It goes into the brain as one signal.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="flex flex-col gap-4">
          <Field>
            <FieldLabel>Title</FieldLabel>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} aria-label="Title" placeholder="Refund policy" />
          </Field>
          <Field>
            <FieldLabel>Text</FieldLabel>
            <Textarea value={text} onChange={(e) => setText(e.target.value)} aria-label="Text" minRows={6} />
            <FieldDescription>Up to 1 MB of text.</FieldDescription>
          </Field>
          {error ? <ErrorLine align="start">{error}</ErrorLine> : null}
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" busy={busy} disabled={!title.trim() || !text.trim()} disabledReason="Give it a title and some text" onClick={() => void submit()}>
          Add to brain
        </Button>
      </DialogFooter>
    </>
  );
}

function AddWebsiteDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent>{open ? <AddWebsiteBody onClose={onClose} onDone={onDone} /> : null}</DialogContent>
    </Dialog>
  );
}

function AddWebsiteBody({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [url, setUrl] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await ingestURL(url.trim());
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Adding the website failed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a website</DialogTitle>
        <DialogDescription>One public page: FounderOS fetches it, keeps the readable text and adds it. No crawl, no JavaScript.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className="flex flex-col gap-4">
          <Field>
            <FieldLabel>Web address</FieldLabel>
            <Input value={url} onChange={(e) => setUrl(e.target.value)} type="url" inputMode="url" aria-label="Web address" placeholder="https://yourcompany.com/pricing" />
          </Field>
          {error ? (
            <ErrorLine align="start" data-testid="brain-url-error">
              {error}
            </ErrorLine>
          ) : null}
        </div>
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" busy={busy} disabled={!url.trim()} disabledReason="Type a web address" onClick={() => void submit()}>
          Add page
        </Button>
      </DialogFooter>
    </>
  );
}
