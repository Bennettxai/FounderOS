import * as React from 'react';
import { VideoPlayer, type VideoMarker, type VideoPlayerHandle } from '@/components/ui/video-player';
import { NOTE_STATUS } from './model';

/**
 * StudioPlayer (§3.2): the library's video-player with Studio's units. Times
 * are milliseconds here and seconds in the library; the version's notes become
 * the seek bar's markers, coloured by status. Watch, the player dock, the
 * compare card and shot previews share it. Space and the arrows (5 s) belong
 * to the library: `keyboard="global"` on Watch, `"focus"` everywhere else.
 * No autoplay with sound, ever (§3.10): nothing autoplays, and shot previews
 * play muted between their in and out points.
 */
export type PlayerNote = { id: string; at_ms: number | null; status: string; body?: string };

export type StudioPlayerProps = {
  src: string | null | undefined;
  poster?: string | null;
  /** 9/16 for short-form, 16/9 otherwise. */
  ratio?: number;
  notes?: PlayerNote[];
  /** Seek here when the nonce changes (?t=, a timestamp chip, a note row). The first one lands once the metadata is in. */
  seekTo?: { at: number; nonce: number } | null;
  /** Play from here and stop here (shot previews). */
  range?: { in: number; out: number } | null;
  onTime?: (ms: number) => void;
  onPlayingChange?: (playing: boolean) => void;
  onNote?: (n: PlayerNote) => void;
  label: string;
  /** No note markers (shot tiles, the compare card). */
  compact?: boolean;
  /** Where Space and the arrows work (the library's `keyboard`). */
  keyboard?: 'focus' | 'global' | false;
  /** Start at once: only with a range (a shot preview the user pressed Play on), which always plays muted. */
  autoPlay?: boolean;
  className?: string;
};

export type PlayerHandle = { toggle: () => void; step: (ms: number) => void; seek: (ms: number) => void; time: () => number; playing: () => boolean };

/** True when keys belong to a text field. */
export function isTyping(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.getAttribute('role') === 'textbox';
}

/** A note's marker tone: open is the accent, can't do an error, fixed and resolved ok, sent and fixing warn. */
export function noteTone(status: string): NonNullable<VideoMarker['tone']> {
  if (status === 'open') return 'accent';
  if (status === 'cant_do') return 'err';
  if (status === 'fixed' || status === 'resolved') return 'ok';
  return 'warn';
}

/** Notes with a time as markers; the library names each "1:23: label", so the label leads with the status. */
export function noteMarkers(notes: PlayerNote[]): VideoMarker[] {
  return notes
    .filter((n) => n.at_ms != null)
    .map((n) => ({ id: n.id, t: n.at_ms! / 1000, label: `${NOTE_STATUS[n.status]?.label ?? n.status}${n.body ? `: ${n.body.slice(0, 60)}` : ''}`, tone: noteTone(n.status) }));
}

export const StudioPlayer = React.forwardRef<PlayerHandle, StudioPlayerProps>(function StudioPlayer(
  { src, poster, ratio = 16 / 9, notes = [], seekTo, range, onTime, onPlayingChange, onNote, label, compact, keyboard = 'focus', autoPlay, className },
  ref,
) {
  const player = React.useRef<VideoPlayerHandle>(null);
  const target = seekTo?.at ?? range?.in ?? 0;
  const t = React.useRef(target);
  const playing = React.useRef(false);
  const nonce = React.useRef(seekTo?.nonce);

  // A new nonce seeks now; the first target waits for the metadata (defaultTime).
  React.useEffect(() => {
    if (!seekTo || seekTo.nonce === nonce.current) return;
    nonce.current = seekTo.nonce;
    t.current = seekTo.at;
    player.current?.seek(seekTo.at / 1000);
  }, [seekTo]);

  React.useImperativeHandle(
    ref,
    () => ({
      toggle: () => player.current?.toggle(),
      step: (ms) => player.current?.seek((t.current + ms) / 1000),
      seek: (ms) => player.current?.seek(ms / 1000),
      time: () => t.current,
      playing: () => playing.current,
    }),
    [],
  );

  return (
    <VideoPlayer
      ref={player}
      data-testid="studio-player"
      src={src || null}
      poster={poster ?? undefined}
      title={label}
      aspect={ratio < 1 ? '9 / 16' : '16 / 9'}
      markers={compact ? undefined : noteMarkers(notes)}
      onMarkerClick={(m) => {
        const n = notes.find((x) => x.id === m.id);
        if (n) onNote?.(n);
      }}
      defaultTime={target > 0 ? target / 1000 : undefined}
      onTimeUpdate={(s) => {
        const ms = Math.round(s * 1000);
        t.current = ms;
        if (range && ms >= range.out) player.current?.pause();
        onTime?.(ms);
      }}
      onPlayingChange={(p) => {
        playing.current = p;
        onPlayingChange?.(p);
      }}
      keyboard={keyboard}
      autoPlay={!!range && autoPlay}
      muted={!!range}
      className={className}
    />
  );
});
