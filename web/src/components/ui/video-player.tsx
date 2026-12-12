'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Maximize, Minimize, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Empty } from '@/components/ui/empty';
import { Slider } from '@/components/ui/slider';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { cn } from '@/lib/utils';

/**
 * Video player (SPEC §13.32, D22, FounderOS Studio Watch and the dock player).
 * A native <video> (preload="metadata", so a server that answers Range requests
 * streams it) under a glass control bar: play, a seek bar with note markers, the
 * time, mute and fullscreen. Space plays and pauses, the arrows step `step`
 * seconds, never while typing. Honest states: no source is absent, a stall
 * spins, a failed load says so with Retry. Reduced motion: no autoplay and the
 * seek bar moves on the media's own time updates.
 */
export type VideoMarker = {
  id: string;
  /** Seconds from the start. */
  t: number;
  label: string;
  /** The dot's colour: a note's status. */
  tone?: 'neutral' | 'accent' | 'ok' | 'warn' | 'err';
};

export type VideoSource = { src: string; type?: string };
export type VideoTrack = { src: string; srcLang: string; label: string; kind?: 'subtitles' | 'captions' | 'descriptions' | 'chapters'; default?: boolean };

export type VideoPlayerHandle = {
  seek: (t: number) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  readonly video: HTMLVideoElement | null;
};

export type VideoPlayerProps = Omit<React.ComponentProps<'section'>, 'onTimeUpdate' | 'title' | 'ref'> & {
  ref?: React.Ref<VideoPlayerHandle>;
  /** One source. null or '' renders the absent state. */
  src?: string | null;
  /** Several encodings; the browser picks the first it can play. */
  sources?: VideoSource[];
  poster?: string;
  /** Names the player for assistive tech. */
  title?: string;
  tracks?: VideoTrack[];
  markers?: VideoMarker[];
  onMarkerClick?: (marker: VideoMarker) => void;
  /** The media's time updates, about four a second while playing, and after every seek. */
  onTimeUpdate?: (t: number, duration: number | null) => void;
  onPlayingChange?: (playing: boolean) => void;
  onEnded?: () => void;
  /** Start here once the metadata is in. */
  defaultTime?: number;
  /** Seconds the arrow keys step. */
  step?: number;
  /** Where Space and the arrows work: inside the player, the whole window, or nowhere. */
  keyboard?: 'focus' | 'global' | false;
  /** Ignored under reduced motion. Browsers only autoplay muted video. */
  autoPlay?: boolean;
  muted?: boolean;
  loop?: boolean;
  crossOrigin?: React.ComponentProps<'video'>['crossOrigin'];
  emptyText?: React.ReactNode;
  errorText?: React.ReactNode;
  /** The video box's aspect ratio. */
  aspect?: string;
};

const DOT = { neutral: 'bg-g-muted', accent: 'bg-g-accent', ok: 'bg-g-ok', warn: 'bg-g-warn', err: 'bg-g-err' } as const;

export function formatTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

const TYPING = 'input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]), textarea, select';
const CONTROL = 'button, a[href], summary, [role=button], [role=slider], [role=option], [role=tab], [role=menuitem], [role=checkbox], [role=switch]';

function VideoPlayer({
  ref,
  src,
  sources,
  poster,
  title,
  tracks,
  markers = [],
  onMarkerClick,
  onTimeUpdate,
  onPlayingChange,
  onEnded,
  defaultTime,
  step = 5,
  keyboard = 'focus',
  autoPlay,
  muted: mutedProp = false,
  loop,
  crossOrigin,
  emptyText = 'No video yet',
  errorText = "This video couldn't load.",
  aspect = '16 / 9',
  className,
  ...props
}: VideoPlayerProps) {
  const rootRef = React.useRef<HTMLElement>(null);
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const reduced = useReducedMotion();
  const [time, setTime] = React.useState(0);
  const [duration, setDuration] = React.useState<number | null>(null);
  const [playing, setPlaying] = React.useState(false);
  const [buffering, setBuffering] = React.useState(false);
  const [ready, setReady] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [muted, setMuted] = React.useState(mutedProp);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [canFullscreen, setCanFullscreen] = React.useState(false);
  const seekedOnce = React.useRef(false);
  const cb = React.useRef({ onTimeUpdate, onPlayingChange, onEnded });
  cb.current = { onTimeUpdate, onPlayingChange, onEnded };

  const hasSource = Boolean(src) || Boolean(sources?.length);
  const sourceKey = src || sources?.map((s) => s.src).join('|') || '';

  React.useEffect(() => setMuted(mutedProp), [mutedProp]);
  React.useEffect(() => {
    // a new source starts over
    setTime(0);
    setDuration(null);
    setPlaying(false);
    setBuffering(false);
    setReady(false);
    setFailed(false);
    seekedOnce.current = false;
  }, [sourceKey]);

  React.useEffect(() => {
    const el = rootRef.current;
    const v = videoRef.current;
    setCanFullscreen(Boolean(document.fullscreenEnabled && el?.requestFullscreen) || Boolean(v && 'webkitEnterFullscreen' in v));
    const onChange = () => setFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // smooth progress while playing; under reduced motion the media's own updates move it
  React.useEffect(() => {
    if (!playing || reduced) return;
    let raf = 0;
    const tick = () => {
      const v = videoRef.current;
      if (v) setTime(v.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, reduced]);

  const dur = duration && Number.isFinite(duration) && duration > 0 ? duration : null;

  const seek = React.useCallback((t: number) => {
    const v = videoRef.current;
    if (!v) return;
    const max = Number.isFinite(v.duration) ? v.duration : Infinity;
    const next = Math.min(Math.max(0, t), max);
    v.currentTime = next;
    setTime(next);
  }, []);
  const play = React.useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    // a refused play (autoplay policy, no source) leaves the player paused, which the paused event already shows
    v.play()?.catch(() => {});
  }, []);
  const pause = React.useCallback(() => videoRef.current?.pause(), []);
  const toggle = React.useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused || v.ended) play();
    else v.pause();
  }, [play]);

  const onMeta = (v: HTMLVideoElement) => {
    setDuration(Number.isFinite(v.duration) ? v.duration : null);
    setReady(true);
    if (defaultTime && !seekedOnce.current) {
      seekedOnce.current = true;
      seek(defaultTime);
    }
  };
  // metadata or an error can land before hydration attaches the handlers: read the element once mounted
  React.useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.readyState >= 1) onMeta(v);
    if (v.error || (sources?.length && v.networkState === 3)) setFailed(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);

  React.useImperativeHandle(ref, () => ({ seek, play, pause, toggle, get video() { return videoRef.current; } }), [seek, play, pause, toggle]);

  const toggleFullscreen = () => {
    const el = rootRef.current;
    const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (el?.requestFullscreen && document.fullscreenEnabled) void el.requestFullscreen().catch(() => {});
    else v?.webkitEnterFullscreen?.();
  };

  // Space and the arrows; returns true when the key was ours
  const keyRef = React.useRef<(e: KeyboardEvent | React.KeyboardEvent) => boolean>(() => false);
  keyRef.current = (e) => {
    if (!hasSource || failed || e.altKey || e.ctrlKey || e.metaKey) return false;
    const target = e.target as HTMLElement | null;
    if (!target || target.closest(TYPING) || target.isContentEditable) return false;
    const inside = rootRef.current?.contains(target) ?? false;
    const dialog = target.closest('[role=dialog], [role=alertdialog]');
    if (dialog && !dialog.contains(rootRef.current)) return false; // a dialog over the player keeps the keys
    const control = target.closest(CONTROL);
    if (control && !inside) return false; // another control on the page keeps its keys
    const onSeekBar = Boolean(control && control.closest('[data-slot="video-seek"]'));
    if (e.key === ' ' || e.key === 'Spacebar') {
      if (control && !onSeekBar) return false; // Space presses the focused button
      toggle();
      return true;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (control && !onSeekBar) return false;
      const v = videoRef.current;
      seek((v?.currentTime ?? 0) + (e.key === 'ArrowLeft' ? -step : step));
      return true;
    }
    return false;
  };
  React.useEffect(() => {
    if (keyboard !== 'global') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (keyRef.current(e)) {
        e.preventDefault();
        e.stopPropagation(); // the seek bar would also step
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [keyboard]);

  const label = title ?? 'Video player';
  const shownTime = Math.min(time, dur ?? time);

  return (
    <section
      ref={rootRef}
      data-slot="video-player"
      aria-label={label}
      data-fullscreen={fullscreen ? '' : undefined}
      data-playing={playing ? '' : undefined}
      onKeyDownCapture={
        keyboard === 'focus'
          ? (e) => {
              if (keyRef.current(e)) {
                e.preventDefault();
                e.stopPropagation();
              }
            }
          : undefined
      }
      className={cn('glass-face @container/vp flex min-w-0 flex-col gap-2 rounded-card p-2 data-[fullscreen]:h-full data-[fullscreen]:rounded-none', className)}
      {...props}
    >
      <div
        data-slot="video-frame"
        className="glass-well relative grid place-items-center overflow-hidden rounded-nested in-data-[fullscreen]:flex-1"
        style={fullscreen ? undefined : { aspectRatio: aspect }}
      >
        {hasSource ? (
          <video
            ref={videoRef}
            key={sourceKey}
            src={src || undefined}
            poster={poster}
            preload="metadata"
            playsInline
            muted={muted}
            loop={loop}
            autoPlay={autoPlay && !reduced}
            crossOrigin={crossOrigin}
            aria-label={label}
            // focusable, so a click on the picture gives the player the keys
            tabIndex={0}
            onClick={toggle}
            onLoadedMetadata={(e) => onMeta(e.currentTarget)}
            onDurationChange={(e) => setDuration(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : null)}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              setTime(v.currentTime);
              cb.current.onTimeUpdate?.(v.currentTime, Number.isFinite(v.duration) ? v.duration : null);
            }}
            onPlay={() => {
              setPlaying(true);
              cb.current.onPlayingChange?.(true);
            }}
            onPause={() => {
              setPlaying(false);
              setBuffering(false);
              cb.current.onPlayingChange?.(false);
            }}
            onWaiting={() => setBuffering(true)}
            onPlaying={() => setBuffering(false)}
            onCanPlay={() => setBuffering(false)}
            onSeeked={(e) => cb.current.onTimeUpdate?.(e.currentTarget.currentTime, Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : null)}
            onEnded={() => cb.current.onEnded?.()}
            onError={() => {
              setFailed(true);
              setBuffering(false);
            }}
            className="size-full object-contain outline-none focus-visible:glass-focus"
          >
            {sources?.map((s, i) => (
              // with <source> children the media element never errors itself: the last source failing means none played
              <source key={s.src} src={s.src} type={s.type} onError={i === sources.length - 1 ? () => setFailed(true) : undefined} />
            ))}
            {tracks?.map((t) => <track key={t.src} src={t.src} srcLang={t.srcLang} label={t.label} kind={t.kind ?? 'subtitles'} default={t.default} />)}
          </video>
        ) : (
          <Empty inline className="p-6">
            <p className="m-0 text-cap text-g-muted">{emptyText}</p>
          </Empty>
        )}
        {hasSource && !failed && !playing && ready ? (
          <span aria-hidden data-slot="video-big-play" className="glass-convex pointer-events-none absolute grid size-12 place-items-center rounded-full bg-g-card-2 text-g-ink">
            <Play className="ms-0.5 size-5" />
          </span>
        ) : null}
        {hasSource && !failed && (buffering || (!ready && playing)) ? (
          <span className="absolute grid place-items-center">
            <Spinner size="lg" label="Buffering" />
          </span>
        ) : null}
        {failed ? (
          <div className="absolute inset-0 grid place-items-center p-4">
            <Empty
              kind="error"
              inline
              onRetry={() => {
                setFailed(false);
                setReady(false);
                videoRef.current?.load();
              }}
            >
              <p className="m-0 text-cap text-g-ink" role="alert">
                {errorText}
              </p>
            </Empty>
          </div>
        ) : null}
      </div>

      {/* Narrow players (under 360 px) put the seek bar on its own line above the buttons, so no control leaves the face (L-W03-7). */}
      <div data-slot="video-controls" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 px-1">
        <Button size="icon-sm" variant="ghost" aria-label={playing ? 'Pause' : 'Play'} disabled={!hasSource || failed} onClick={toggle}>
          {playing ? <Pause /> : <Play />}
        </Button>
        <span data-slot="video-time" className="flex-none text-faint tabular-nums text-g-ink">
          {formatTime(shownTime)}
          {dur ? <span className="text-g-muted @max-[360px]/vp:hidden"> / {formatTime(dur)}</span> : null}
        </span>
        <div data-slot="video-seek" className="relative mx-2 min-w-0 flex-1 @max-[360px]/vp:order-first @max-[360px]/vp:mx-1 @max-[360px]/vp:basis-full">
          <Slider
            aria-label="Seek"
            min={0}
            max={dur ?? 1}
            step={0.1}
            value={dur ? shownTime : 0}
            disabled={!dur || failed}
            formatValue={(v) => (dur ? `${formatTime(v)} of ${formatTime(dur)}` : formatTime(v))}
            onValueChange={(v) => seek(Array.isArray(v) ? (v[0] ?? 0) : (v as number))}
          />
          {dur && markers.length ? (
            <div role="group" aria-label="Notes" data-slot="video-markers" className="pointer-events-none absolute inset-x-0 top-1/2 h-0">
              {markers.map((m) => {
                const at = Math.min(Math.max(m.t, 0), dur);
                return (
                  <Tooltip key={m.id}>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          data-slot="video-marker"
                          data-tone={m.tone ?? 'accent'}
                          aria-label={`${formatTime(at)}: ${m.label}`}
                          onClick={() => {
                            seek(at);
                            onMarkerClick?.(m);
                          }}
                          className="pointer-events-auto absolute grid size-4 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full outline-none focus-visible:glass-focus"
                          style={{ left: `${(at / dur) * 100}%` }}
                        />
                      }
                    >
                      <span aria-hidden className={cn('size-2 rounded-full shadow-[0_0_0_2px_var(--g-card-2)]', DOT[m.tone ?? 'accent'])} />
                    </TooltipTrigger>
                    <TooltipContent>
                      <span className="tabular-nums text-g-muted">{formatTime(at)}</span> {m.label}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
          ) : null}
        </div>
        <span aria-hidden className="hidden flex-1 @max-[360px]/vp:block" />
        <Button size="icon-sm" variant="ghost" aria-label={muted ? 'Unmute' : 'Mute'} disabled={!hasSource || failed} onClick={() => setMuted((x) => !x)}>
          {muted ? <VolumeX /> : <Volume2 />}
        </Button>
        {canFullscreen ? (
          <Button size="icon-sm" variant="ghost" aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'} disabled={!hasSource || failed} onClick={toggleFullscreen}>
            {fullscreen ? <Minimize /> : <Maximize />}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

export { VideoPlayer };
