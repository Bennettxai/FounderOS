'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.
// glass-lint-allow raw-colour: swatches show each ground and accent as itself, not the current tokens

import * as React from 'react';
import { Palette } from 'lucide-react';
import { RadioGroup as BaseRadioGroup } from '@base-ui/react/radio-group';
import { Radio as BaseRadio } from '@base-ui/react/radio';
import { cn } from '@/lib/utils';
import { useAppearance } from '@/components/ui/appearance';
import { ACCENTS, ACCENT_LABELS, GROUNDS, GROUND_LABELS, type Accent, type GroundPref, type Pref } from '@/lib/appearance-model';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';

const GROUND_SWATCH: Record<GroundPref, string> = {
  white: 'bg-[var(--ground-swatch-white)]',
  grey: 'bg-[var(--ground-swatch-grey)]',
  black: 'bg-[var(--ground-swatch-black)]',
  dots: 'bg-[var(--ground-swatch-black)] bg-[radial-gradient(rgba(205,215,232,0.5)_1px,transparent_1.4px)] bg-[length:6px_6px]',
  auto: 'bg-[linear-gradient(135deg,var(--ground-swatch-white)_50%,var(--ground-swatch-grey)_50%)]',
};
/* fixed accent colours (each swatch shows its own accent, not the current one) */
const ACCENT_SWATCH: Record<Accent, string> = {
  ice: 'bg-[#9fc6ff]',
  lime: 'bg-[#2fa84f]',
  ember: 'bg-[#ff4557]',
  mint: 'bg-[#00ffab]',
};

function Swatches<T extends string>({ label, value, options, onChange, render, name }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void; render: (v: T) => React.ReactNode; name: (v: T) => string }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-faint uppercase tracking-wider text-g-muted">{label}</p>
      <BaseRadioGroup value={value} onValueChange={(v) => onChange(v as T)} aria-label={label} className="flex flex-wrap gap-2">
        {options.map((o) => (
          <BaseRadio.Root
            key={o}
            value={o}
            aria-label={name(o)}
            title={name(o)}
            className="flex flex-col items-center gap-1.5 rounded-input p-1 outline-none focus-visible:glass-focus data-[checked]:[&>span:first-child]:shadow-[var(--g-shadow-sm),0_0_0_2px_rgba(var(--g-accent-rgb),0.6),0_0_14px_-2px_var(--gl-glow)]"
          >
            {render(o)}
            <span className="text-faint text-g-muted">{name(o)}</span>
          </BaseRadio.Root>
        ))}
      </BaseRadioGroup>
    </div>
  );
}

function PrefRow({ label, value, onChange }: { label: string; value: Pref; onChange: (v: Pref) => void }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-[13px] text-g-ink">{label}</span>
      <BaseRadioGroup value={value} onValueChange={(v) => onChange(v as Pref)} aria-label={label} className="glass-track flex gap-0.5 rounded-pill p-[3px]">
        {(['auto', 'full', 'reduced'] as const).map((p) => (
          <BaseRadio.Root
            key={p}
            value={p}
            className="h-6 rounded-pill px-2.5 text-faint capitalize text-g-muted outline-none glass-transition focus-visible:glass-focus data-[checked]:bg-g-card-2 data-[checked]:text-g-ink data-[checked]:shadow-[var(--g-shadow-sm)]"
          >
            {p === 'auto' ? 'System' : p}
          </BaseRadio.Root>
        ))}
      </BaseRadioGroup>
    </div>
  );
}

/** Ground, accent, transparency and motion (SPEC §14.1.14). Changing ground or accent relights every face. */
function AppearancePicker({ className, showPreferences = true }: { className?: string; showPreferences?: boolean }) {
  const { prefs, setGround, setAccent, setTransparency, setMotion } = useAppearance();
  return (
    <div data-slot="appearance-picker" className={cn('flex flex-col gap-5', className)}>
      <Swatches
        label="Ground"
        value={prefs.ground}
        options={[...GROUNDS, 'auto'] as GroundPref[]}
        onChange={setGround}
        name={(g) => GROUND_LABELS[g].name}
        render={(g) => <span aria-hidden className={cn('block h-8 w-12 rounded-[10px] shadow-[var(--g-shadow-sm)]', GROUND_SWATCH[g])} />}
      />
      <Swatches
        label="Accent"
        value={prefs.accent}
        options={ACCENTS}
        onChange={setAccent}
        name={(a) => ACCENT_LABELS[a].name}
        render={(a) => <span aria-hidden className={cn('block size-8 rounded-full bg-[image:var(--gl-convex)] shadow-[var(--g-shadow-sm)]', ACCENT_SWATCH[a])} />}
      />
      {showPreferences ? (
        <div className="flex flex-col gap-3">
          <PrefRow label="Transparency" value={prefs.transparency} onChange={setTransparency} />
          <PrefRow label="Motion" value={prefs.motion} onChange={setMotion} />
        </div>
      ) : null}
    </div>
  );
}

/** The picker in a popover, for a top bar. */
function AppearancePopover({ label = 'Appearance' }: { label?: string }) {
  return (
    <Popover>
      <PopoverTrigger render={<Button size="icon-sm" variant="ghost" aria-label={label} />}>
        <Palette />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <AppearancePicker />
      </PopoverContent>
    </Popover>
  );
}

export { AppearancePicker, AppearancePopover };
