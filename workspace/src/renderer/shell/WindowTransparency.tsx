import { Check, ImagePlus } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import mark from '../assets/founderos-mark.png';
import { appearance, appearanceTokens, defaults, limits } from './appearance';
import { photoTypes, prepareThemePhoto } from './theme-photo';
import { wallpapers } from '../../../../web/wallpapers';

export { applyTransparency, readTransparency } from './appearance';

const button = 'glass-row glass-transition inline-flex items-center gap-1.5 rounded-input px-2 py-1 text-cap text-g-muted hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus disabled:opacity-50';

function Slider({ setting }: { setting: keyof typeof defaults }) {
  const value = useStore(appearance, state => state[setting]);
  const shade = setting === 'shade';
  const id = 'window-' + setting;
  const max = limits[setting];
  const start = shade ? 'Light' : 'Opaque';
  const end = shade ? 'Dark' : max + '%';
  const text = value === 0 ? start : shade && value === max ? end : value + (shade ? '% dark' : '% transparent');
  const update = (n: number) => appearance.setState({ [setting]: n });
  return (
    <div className="py-2 text-body">
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="me-auto">{shade ? 'Light to dark' : 'Window transparency'}</label>
        <output htmlFor={id} className="text-cap tabular-nums text-g-muted">{shade ? text : value + '%'}</output>
        <button type="button" className={button} aria-label={'Reset ' + setting} onClick={() => update(defaults[setting])}>Reset</button>
      </div>
      <div className="-mx-2 mt-1 flex items-center gap-2">
        <button type="button" className={button} onClick={() => update(0)}>{start}</button>
        <input id={id} type="range" min={0} max={max} step={1} value={value}
          className="h-6 min-w-0 flex-1 cursor-pointer accent-[var(--g-accent)] focus-visible:glass-focus"
          aria-valuetext={text} onChange={e => update(e.currentTarget.valueAsNumber)} />
        <button type="button" className={button} onClick={() => update(max)}>{end}</button>
      </div>
    </div>
  );
}

export function WindowTransparency() {
  return (
    <div data-transparency>
      <Slider setting="transparency" />
      <p data-transparency-note className="pb-2 text-cap text-g-muted">Reduce Transparency is on. Your setting will apply when you turn it off.</p>
    </div>
  );
}

export function WindowPhoto() {
  const photo = useStore(appearance, state => state.photo);
  // Let the glass sample the same local JPEG before the canvas tint and blur.
  useLayoutEffect(() => {
    if (!photo) return;
    const root = document.getElementById('root')!;
    root.style.setProperty('--window-photo', `url("${photo.src}")`);
    return () => { root.style.removeProperty('--window-photo'); };
  }, [photo]);
  return photo && <img data-window-photo src={photo.src} alt="" draggable={false} />;
}

function GlassControls() {
  const state = useStore(appearance);
  const { color, photo, photoUnsaved, transparency } = state;
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const swatch = color ?? photo?.color ?? appearanceTokens(state).accent;

  async function choosePhoto(file: File) {
    setBusy(true);
    setError('');
    try {
      const photo = await prepareThemePhoto(file);
      appearance.setState({ photo, color: undefined });
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not open this photo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border-b border-g-line pb-2">
      <div data-theme-preview aria-hidden="true" className="relative isolate mt-2 overflow-hidden rounded-nested border border-g-line p-2">
        {photo && <img src={photo.src} alt="" className="absolute inset-0 -z-10 size-full object-cover" draggable={false} />}
        <div className="flex items-center gap-2 rounded-input border border-g-line bg-[var(--app-veil)] px-3 py-2 backdrop-blur-md">
          <img src={mark} alt="" className="founderos-mark size-4" draggable={false} />
          <span className="flex-1 text-body font-medium text-g-ink">FounderOS</span>
          <span className="size-3 rounded-full bg-g-ink" />
          <span className="size-3 rounded-full bg-g-muted" />
          <span className="size-3 rounded-full bg-g-accent" />
        </div>
      </div>
      <div role="group" aria-label="Wallpaper examples" className="mt-2 grid grid-cols-2 gap-2">
        {wallpapers.map(item => (
          <button key={item.id} type="button" data-wallpaper={item.id} aria-pressed={photo?.src === item.src}
            className={button + ' min-w-0 flex-col px-1 aria-pressed:ring-1 aria-pressed:ring-g-accent'}
            disabled={busy} onClick={() => {
              setError('');
              appearance.setState({ photo: item, color: undefined });
            }}>
            <img src={item.src} alt="" className="h-14 w-full rounded-input object-cover" draggable={false} />
            {item.name}
          </button>
        ))}
      </div>
      <div className="-mx-2 my-1.5 flex flex-wrap items-center gap-1">
        <input data-theme-photo ref={fileInput} type="file" accept={photoTypes.join(',')} hidden
          aria-label="Choose a wallpaper photo" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void choosePhoto(file);
          }} />
        <button type="button" className={button} disabled={busy} onClick={() => fileInput.current?.click()}>
          <ImagePlus className="size-4" /> {busy ? 'Preparing photo…' : photo ? 'Change photo' : 'Add photo'}
        </button>
        {photo && <button data-theme-remove type="button" className={button} disabled={busy} aria-label="Remove photo"
          onClick={() => { setError(''); appearance.setState({ photo: undefined }); }}>Remove</button>}
        <button data-theme-reset type="button" className={button + ' ms-auto'} disabled={busy || (!photo && !color)}
          title="Restore FounderOS colors and clear the photo. Keep both sliders."
          onClick={() => { setError(''); appearance.setState({ photo: undefined, color: undefined }); }}>Reset theme</button>
      </div>
      {error && <p className="mb-2 text-cap text-g-ink" role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-2 text-body">
        <label className="inline-flex cursor-pointer items-center gap-2">
          Glass color
          <input data-theme-color type="color" value={swatch} aria-label="Glass color" disabled={busy}
            className="h-7 w-9 cursor-pointer rounded-input border border-g-line bg-g-well p-1 focus-visible:glass-focus"
            onChange={event => appearance.setState({ color: event.currentTarget.value })} />
        </label>
        <span className="text-cap uppercase tabular-nums text-g-muted">{swatch}</span>
        {photo && <button data-theme-auto type="button" className={button + ' ms-auto'} disabled={busy}
          aria-pressed={!color} aria-label={color ? 'Use photo color' : 'Using photo color'}
          onClick={() => appearance.setState({ color: undefined })}>
          {color ? 'Use photo color' : <><Check aria-hidden="true" className="size-3.5 text-g-accent" /> Photo color</>}
        </button>}
      </div>
      <p className="mt-1 text-cap text-g-muted" role="status">
        {photoUnsaved ? 'Photo changes apply to this window only. Local storage is unavailable.'
          : photo && !transparency ? 'Raise transparency to see the photo behind your apps.'
          : photo ? 'Saved only on this device.' : 'Add a local photo to match the glass to its colors.'}
      </p>
    </div>
  );
}

export function ThemeSettings() {
  return (
    <div data-theme-settings>
      <GlassControls />
      <Slider setting="shade" />
      <div className="border-t border-g-line"><WindowTransparency /></div>
    </div>
  );
}
