/**
 * Apps settings and the rail popover share the same editor and device preferences.
 * Hidden pages stay in the editor so the entire rail can be restored.
 */
import { ChevronRight, Settings, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { APP_NAME_MAX, DEFAULT_APP_PREFS, appName, renameApp, toggleApp } from '../../shared/app-prefs';
import { OPERATOR_SECTIONS, type AppEntry } from '../../shared/apps';
import { appPrefs, useAppPrefs } from './app-prefs';
import { PageIcon } from './page-icon';

const control = 'glass-row glass-transition inline-flex h-7 min-w-7 items-center justify-center rounded-input text-cap text-g-muted outline-none hover:glass-row-hover hover:text-g-ink focus-visible:glass-focus disabled:opacity-25';
const total = OPERATOR_SECTIONS.reduce((n, s) => n + s.apps.length, 0);

/**
 * The page's name, edited in place. Every keystroke is saved (tidied), so the
 * rail follows as you type and closing the settings never loses a name; the
 * field keeps what you typed until you leave it. Escape puts back the name
 * from before this edit.
 */
function NameField({ app, name, shown }: { app: AppEntry; name: string; shown: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const before = useRef('');
  const rename = (value: string) => appPrefs.setState(prefs => renameApp(prefs, app, value));
  return (
    <input
      type="text"
      value={draft ?? name}
      placeholder={app.label}
      maxLength={APP_NAME_MAX}
      spellCheck={false}
      aria-label={`Name for ${app.label}`}
      title={`Rename ${app.label}. Leave it empty to use its own name.`}
      className={cn(
        'h-7 min-w-0 flex-1 rounded-input bg-transparent px-2 text-body outline-none placeholder:text-g-dim hover:bg-g-well focus-visible:glass-focus',
        shown ? 'text-g-ink' : 'text-g-muted',
      )}
      onChange={(event) => {
        if (draft === null) before.current = name;
        setDraft(event.target.value);
        rename(event.target.value);
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape' && draft !== null) {
          event.stopPropagation(); // undo the edit; the next Escape closes the settings
          rename(before.current);
          setDraft(null);
        }
      }}
    />
  );
}

export function AppsOptions({ popover = false }: { popover?: boolean }) {
  const prefs = useAppPrefs();
  const Title = popover ? PopoverTitle : 'h3';
  const custom = prefs.hidden.length > 0 || Object.keys(prefs.names).length > 0;
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-1">
        <Title className="text-body font-medium">Show in Operator</Title>
        <output className="ms-auto text-cap tabular-nums text-g-muted">{total - prefs.hidden.length} of {total} shown</output>
        <button type="button" className={cn(control, 'px-2')} disabled={!custom}
          aria-label="Reset app visibility and names" title="Restore all pages and original names"
          onClick={() => appPrefs.setState(DEFAULT_APP_PREFS, true)}>
          Reset
        </button>
        {popover && <PopoverClose aria-label="Close Apps settings" className={control}><X className="size-4" /></PopoverClose>}
      </div>
      <p className="shrink-0 border-b border-g-line pb-2 text-cap text-g-muted">Select a name to edit. Changes stay on this device.</p>
      <div className={popover ? 'min-h-0 overflow-y-auto overscroll-contain pb-1 [scrollbar-width:thin]' : undefined}>
        {OPERATOR_SECTIONS.map((section) => (
          <fieldset key={section.id} className="mt-2 min-w-0">
            <legend className="mb-1 px-1 text-faint font-medium uppercase tracking-wider text-g-muted">{section.label}</legend>
            {section.apps.map((app) => {
              const shown = !prefs.hidden.includes(app.route);
              const name = appName(app, prefs);
              return (
                <div key={app.route} data-app-option={app.route} className="glass-row flex h-8 items-center gap-1 rounded-input px-1 hover:glass-row-hover">
                  <PageIcon route={app.route} className={shown ? 'text-g-muted' : 'text-g-dim'} />
                  <NameField app={app} name={name} shown={shown} />
                  <label className="grid size-8 shrink-0 cursor-pointer place-items-center" title={shown ? `Hide ${name}` : `Show ${name}`}>
                    <input
                      type="checkbox"
                      value={app.route}
                      checked={shown}
                      aria-label={`Show ${name} in Operator`}
                      className="size-4 cursor-pointer accent-[var(--g-accent)] focus-visible:glass-focus"
                      onChange={() => appPrefs.setState(prefs => toggleApp(prefs, app.route))}
                    />
                  </label>
                </div>
              );
            })}
          </fieldset>
        ))}
      </div>
    </>
  );
}

export function AppsCustomize({ onSettings }: { onSettings(): void }) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="rail-customize"
            data-apps-customize=""
            aria-label="Apps settings"
            title="Apps settings"
          />
        }
      >
        <Settings aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={26}
        initialFocus={() => document.querySelector<HTMLInputElement>('[data-apps-options] input[type="checkbox"]')}
        className="flex max-h-[calc(100vh-32px)] w-[336px] flex-col p-3 [--gl-edge-a:25%]"
        data-apps-options=""
      >
        <AppsOptions popover />
        <div className="mt-2 shrink-0 border-t border-g-line pt-2">
          <PopoverClose data-apps-settings="" aria-haspopup="dialog" className={cn(control, 'h-8 w-full justify-between px-2 text-body')}
            onClick={onSettings}>
            FounderOS settings<ChevronRight className="size-4" />
          </PopoverClose>
        </div>
      </PopoverContent>
    </Popover>
  );
}
