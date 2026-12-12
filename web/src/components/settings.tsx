'use client';
// © 2026 Brody Glanville. All rights reserved. Proprietary and confidential; see LICENSE.

import * as React from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';

/**
 * Settings block (SPEC §15.2.4): tabbed sections of setting cards, and a save
 * bar (chrome glass, sticky bottom) that appears only when something changed.
 * Sections and their forms come in as props; the block owns the dirty state
 * and the save flow.
 */
export type SettingsSection = { id: string; label: string; content: React.ReactNode };

export type SettingsBlockProps = {
  sections: SettingsSection[];
  /** True when there are unsaved changes (controlled by the caller's form state). */
  dirty: boolean;
  onSave: () => Promise<void> | void;
  onDiscard: () => void;
  defaultSection?: string;
  savedMessage?: string;
  className?: string;
};

const PARAM = 'section';

export function SettingsBlock({ sections, dirty, onSave, onDiscard, defaultSection, savedMessage = 'Settings saved', className }: SettingsBlockProps) {
  const [busy, setBusy] = React.useState(false);
  // The tab is kept in ?section=. It is read after mount (the server can't see the URL's search, so reading it
  // during render breaks hydration), and an unknown id falls back instead of leaving no panel.
  const [picked, setPicked] = React.useState<string | undefined>(defaultSection);
  const ids = sections.map((s) => s.id);
  const known = (id: string | null | undefined): id is string => id != null && ids.includes(id);
  React.useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get(PARAM);
    if (known(fromUrl)) setPicked(fromUrl);
    // read once, on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const active = known(picked) ? picked : ids[0];
  const pick = (v: string) => {
    setPicked(v);
    const url = new URL(window.location.href);
    url.searchParams.set(PARAM, v);
    window.history.replaceState(window.history.state, '', url);
  };
  return (
    <div data-slot="settings" className={['relative flex flex-col gap-6 pb-24', className].filter(Boolean).join(' ')}>
      <Tabs value={active} onValueChange={(v) => pick(String(v))}>
        <TabsList overflow="scroll">
          {sections.map((s) => (
            <TabsTrigger key={s.id} value={s.id}>
              {s.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {sections.map((s) => (
          <TabsContent key={s.id} value={s.id} className="flex flex-col gap-4">
            {s.content}
          </TabsContent>
        ))}
      </Tabs>
      {dirty ? (
        <div
          data-slot="settings-save-bar"
          data-glass="chrome"
          role="region"
          aria-label="Unsaved changes"
          className="glass-chrome sticky bottom-4 z-[5] mx-auto flex w-full max-w-xl items-center justify-between gap-3 rounded-pill px-5 py-2.5 shadow-[0_0_0_1px_var(--gl-groove),0_12px_28px_-12px_var(--gl-drop),inset_0_0_0_1px_var(--gl-highlight)] [animation:gl-rise_var(--dur-arrive)_var(--ease-spring)]"
        >
          <span className="text-[13px] text-g-ink">You have unsaved changes</span>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={onDiscard}>
              Discard
            </Button>
            <Button
              size="sm"
              variant="primary"
              busy={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onSave();
                  toast.success(savedMessage);
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : 'Couldn’t save');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Save
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** A settings card: a titled group of fields. */
export function SettingsCard({ title, description, children }: { title: React.ReactNode; description?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card padding="md">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  );
}
