import { useContext, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { RAIL } from '@/app/nav';
import { SettingsCard } from '@/components/settings';
import { useAppearance } from '@/components/ui/appearance';
import { AppearancePicker } from '@/components/ui/appearance-picker';
import { Button } from '@/components/ui/button';
import { ErrorLine } from '@/components/ui/error-line';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Muted } from '@/components/ui/typography';
import { APPEARANCE_KEY, settingsAppearanceStore } from '@/lib/appearance-sync';
import { LocalLook, prepareWallpaper } from '@/lib/workspace-look';
import { wallpapers } from '../../../../wallpapers';

/**
 * Appearance (§3.4): the library picker, inline. A change applies at once
 * (Ground Shift) and the frame's appearance sync saves it to the server and
 * the cookie mirror, without the save bar. It works from the cookie when the
 * server is down; then the copy here is on this device only.
 */
export function AppearanceTab() {
  // The frame's appearance sync owns this query; this reads the same cache entry.
  const server = useQuery({
    queryKey: APPEARANCE_KEY,
    queryFn: settingsAppearanceStore.load,
    retry: false,
    staleTime: 5 * 60_000,
  });
  return (
    <>
      <SettingsCard title="Appearance" description="Your own ground, accent, transparency and motion. Other people keep theirs.">
        <AppearancePicker />
        {server.error ? (
          <ErrorLine live>Your appearance couldn't be saved to the server, so it's kept on this device only. {server.error.message}</ErrorLine>
        ) : (
          <Muted>Saved to your account as you change it.</Muted>
        )}
      </SettingsCard>
      <WorkspaceAppearance />
    </>
  );
}

export function WorkspaceAppearance() {
  const local = useContext(LocalLook);
  const { resolved } = useAppearance();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  if (!local) return null;
  const { look, error, change } = local;
  const reduced = resolved.transparency === 'reduced';
  async function choose(file?: File) {
    if (!file) return;
    setBusy(true);
    setIssue('');
    try {
      change({ photo: await prepareWallpaper(file) });
    } catch (e) {
      setIssue(e instanceof Error ? e.message : 'Could not read that image.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsCard title="This workspace" description="Your wallpaper and sidebar choices stay on this device for this workspace.">
      <div role="group" aria-label="Wallpaper examples" className="flex flex-wrap gap-3">
        {wallpapers.map(({ id, src, name, color }) => (
          <Button
            key={id}
            aria-pressed={look.photo?.url === src}
            disabled={busy}
            className="flex-col gap-1 rounded-input p-1 pb-2 aria-pressed:ring-2 aria-pressed:ring-g-accent"
            onClick={() => {
              setIssue('');
              change({ photo: { url: src, tint: color } });
            }}
          >
            <img alt="" src={src} className="h-20 w-36 rounded-input object-cover" />
            {name}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {look.photo && <img className="h-16 w-28 rounded-input object-cover" alt="Current wallpaper" src={look.photo.url} />}
        <input
          ref={input}
          type="file"
          hidden
          aria-label="Wallpaper file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            void choose(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <Button disabled={busy} onClick={() => input.current?.click()}>
          <ImagePlus />
          {busy ? 'Preparing photo' : look.photo ? 'Change photo' : 'Choose photo'}
        </Button>
        {look.photo && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setIssue('');
              change({ photo: null });
            }}
          >
            Remove photo
          </Button>
        )}
      </div>
      {(issue || error) && <ErrorLine live>{issue || error}</ErrorLine>}
      {look.photo && (
        <>
          {reduced && <Muted>Set Transparency to Full above to show your wallpaper.</Muted>}
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <div className="flex justify-between text-faint">
                <span>Transparency</span>
                <span className="tabular-nums">{look.show}%</span>
              </div>
              <Slider
                aria-label="Transparency"
                max={50}
                disabled={reduced}
                value={look.show}
                formatValue={(v) => v + '%'}
                onValueChange={(v) => change({ show: Number(v) })}
              />
            </div>
            <div>
              <div className="flex justify-between text-faint">
                <span>Light</span>
                <span>Dark</span>
              </div>
              <Slider aria-label="Light to dark" disabled={reduced} value={look.shade} onValueChange={(v) => change({ shade: Number(v) })} />
            </div>
          </div>
        </>
      )}
      <div className="border-t border-g-line pt-4">
        <div className="mb-3 text-faint text-g-muted">Desktop sidebar</div>
        <div className="flex flex-wrap gap-4">
          {RAIL.map(({ id, label }) => {
            if (id !== 'agents' && id !== 'terminals' && id !== 'brain') return null;
            return (
              <Switch
                key={id}
                aria-label={label}
                checked={!look.hidden.includes(id)}
                onCheckedChange={(on) =>
                  change({
                    hidden: on ? look.hidden.filter((h) => h !== id) : [...look.hidden, id],
                  })
                }
              >
                {label}
              </Switch>
            );
          })}
        </div>
      </div>
    </SettingsCard>
  );
}
