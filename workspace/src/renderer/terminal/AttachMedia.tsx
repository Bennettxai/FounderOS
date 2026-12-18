import { ImagePlus } from 'lucide-react';
import { useRef } from 'react';
import { MEDIA_ACCEPT } from '../../shared/terminal-media';
import { BarButton } from '../space/TileFrame';
import { localMediaTarget } from './media';
import { focusTerminal, pasteTerminalMedia, type TerminalSpec } from './terminal-runtime';

export function AttachMedia({ session, onSelect }: { session: TerminalSpec & { paneId: string }; onSelect?(): void }) {
  const picker = useRef<HTMLInputElement>(null);
  if (!localMediaTarget(session)) return null;
  const id = session.paneId;
  return <>
    <BarButton label="Attach photos or videos" data-attach-media={id} onClick={e => {
      e.stopPropagation();
      onSelect?.();
      focusTerminal(id);
      picker.current?.click();
    }}><ImagePlus /></BarButton>
    <input ref={picker} type="file" hidden multiple accept={MEDIA_ACCEPT} data-terminal-media={id}
      onClick={e => e.stopPropagation()}
      onChange={e => {
        const files = Array.from(e.currentTarget.files ?? []);
        e.currentTarget.value = '';
        if (files.length) void pasteTerminalMedia(id, files);
      }} />
  </>;
}
