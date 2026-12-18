/**
 * A page card's body: one FounderOS page in a <webview>, on the same signed-in
 * session APPS uses. The page's own sidebar is hidden and its old emblem shows
 * the FounderOS mark, exactly as in APPS.
 */
import { RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { APPS_PARTITION } from '../../../shared/apps';
import { appUrl } from '../../../shared/urls';
import { followAppShortcuts } from '../../apps/app-prefs';
import { markSwap } from '../../apps/guest-mark';
import { followGuestTheme } from '../../apps/guest-theme';

type Webview = Electron.WebviewTag;

export function PageBody({ base, route, reloadSeq }: { base: string; route: string; reloadSeq: number }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const wvRef = useRef<Webview | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // Built by hand so the partition is set before the first navigation (it
    // cannot change after); popups go to main's window-open handler.
    const wv = document.createElement('webview') as Webview;
    wv.setAttribute('partition', APPS_PARTITION);
    wv.setAttribute('allowpopups', '');
    wv.setAttribute('src', appUrl(base, route));
    host.appendChild(wv);
    wvRef.current = wv;

    // The inserted stylesheets live in one loaded document: a full navigation
    // drops them, so every new document gets them.
    const mark = markSwap(wv, base);
    const theme = followGuestTheme(wv);
    const stopShortcuts = followAppShortcuts(wv);
    let ready = false;
    const onNavigate = (e: Electron.DidNavigateEvent) => {
      mark.fresh();
      if (ready) mark.sync(e.url);
    };
    const onInPage = (e: Electron.DidNavigateInPageEvent) => {
      if (e.isMainFrame && ready) mark.sync(e.url);
    };
    const onStart = () => {
      setLoading(true);
      setFailure(null);
    };
    const onStop = () => setLoading(false);
    const onReady = () => {
      ready = true;
      void theme.apply().catch(() => undefined);
      mark.sync(wv.getURL());
    };
    const onFail = (e: Electron.DidFailLoadEvent) => {
      if (!e.isMainFrame || e.errorCode === -3) return; // -3: superseded by another navigation
      setFailure(`${e.errorDescription || 'load failed'} (${e.errorCode})`);
    };
    wv.addEventListener('did-start-loading', onStart);
    wv.addEventListener('did-stop-loading', onStop);
    wv.addEventListener('did-navigate', onNavigate);
    wv.addEventListener('did-navigate-in-page', onInPage);
    wv.addEventListener('dom-ready', onReady);
    wv.addEventListener('did-fail-load', onFail);
    return () => {
      theme.dispose();
      stopShortcuts();
      wv.removeEventListener('did-start-loading', onStart);
      wv.removeEventListener('did-stop-loading', onStop);
      wv.removeEventListener('did-navigate', onNavigate);
      wv.removeEventListener('did-navigate-in-page', onInPage);
      wv.removeEventListener('dom-ready', onReady);
      wv.removeEventListener('did-fail-load', onFail);
      wv.remove();
      wvRef.current = null;
    };
  }, [base, route]);

  const retry = () => {
    setFailure(null);
    wvRef.current?.setAttribute('src', appUrl(base, route));
  };

  useEffect(() => {
    if (reloadSeq > 0) retry();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadSeq]);

  return (
    <div className="relative h-full w-full" data-page-route={route} data-page-loading={loading || undefined}>
      {/* React never renders into this host; the webview is appended by hand. */}
      <div ref={hostRef} className="flex h-full w-full [&>webview]:flex [&>webview]:h-full [&>webview]:w-full" />
      {failure ? (
        <div className="absolute inset-0 flex flex-col items-start gap-3 bg-g-layer p-6 text-body select-text" data-page-error>
          <span className="text-g-err">FounderOS did not answer</span>
          <span className="max-w-[520px] break-words text-cap text-g-muted">
            {appUrl(base, route)}: {failure}
          </span>
          <Button size="sm" onClick={retry}>
            <RotateCw /> Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}
