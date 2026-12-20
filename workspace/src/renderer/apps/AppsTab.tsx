/**
 * APPS renders the chosen FounderOS page in a <webview> on the persistent
 * `persist:founderos` session. Settings and links can open pages off the rail.
 * Each person can hide pages and rename them for themselves (AppsCustomize).
 * Main checks every attach and keeps the page on FounderOS; other links open
 * in the default browser. A row's small button sends its page to the Space
 * as a card.
 *
 * Each embedded page uses the rail for navigation. The page's old emblem
 * shows the FounderOS mark (guest-mark.ts).
 */
import { ArrowLeft, ArrowRight, LayoutGrid, Minus, Plus, RotateCw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { shownSections } from '../../shared/app-prefs';
import { APPS_PARTITION, DEFAULT_APP_ROUTE, OPERATOR_SECTIONS, routeOfUrl, type AppEntry } from '../../shared/apps';
import type { AppConfig } from '../../shared/channels';
import { appUrl, CONTENT_URL } from '../../shared/urls';
import { founderos } from '../api';
import { appDestination } from '../shell/nav';
import { APP_ZOOM, appZoom, followAppShortcuts, useAppPrefs } from './app-prefs';
import { AppsCustomize } from './AppsCustomize';
import { markSwap } from './guest-mark';
import { followGuestTheme } from './guest-theme';
import { PageIcon } from './page-icon';

export type AppNav = { route: string; seq: number };

type Webview = Electron.WebviewTag;

export function AppsTab({
  config,
  nav,
  reloadSeq,
  layer,
  onCard,
  onSettings,
  onSystemLink,
}: {
  config: AppConfig;
  nav: AppNav;
  reloadSeq: number;
  /** Whether the rail shows; the app owns it (shell/nav.ts). */
  layer: boolean;
  /** Put this page on the Space as a card. */
  onCard(app: AppEntry): void;
  onSettings(): void;
  onSystemLink(route: string): void;
}) {
  const base = config.baseUrl;
  const zoom = useStore(appZoom);
  const sections = shownSections(OPERATOR_SECTIONS, useAppPrefs());
  const hostRef = useRef<HTMLDivElement>(null);
  const wvRef = useRef<Webview | null>(null);
  const ready = useRef(false);
  const handledNav = useRef(nav.seq);
  // Only the initial default follows the rail. Explicit links can open hidden pages.
  const [firstRoute] = useState(() =>
    (nav.seq === 0 && nav.route === DEFAULT_APP_ROUTE) || appDestination(nav.route)?.tab !== 'apps'
      ? sections[0]?.apps[0]?.route ?? DEFAULT_APP_ROUTE : nav.route,
  );

  const [url, setUrl] = useState(() => appUrl(base, firstRoute));
  // The rail item clicked, until its page commits.
  const [pending, setPending] = useState<string | null>(firstRoute);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<{ url: string; message: string } | null>(null);
  const [history, setHistory] = useState({ back: false, forward: false });

  const syncHistory = useCallback(() => {
    const wv = wvRef.current;
    if (wv && ready.current) setHistory({ back: wv.canGoBack(), forward: wv.canGoForward() });
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // Built by hand so the partition is set before the first navigation (it
    // cannot change after) and `allowpopups` is a plain attribute: popups go
    // to main's window-open handler, which opens them in the browser.
    const wv = document.createElement('webview') as Webview;
    wv.style.visibility = 'hidden';
    wv.setAttribute('partition', APPS_PARTITION);
    wv.setAttribute('allowpopups', '');
    wv.setAttribute('src', appUrl(base, firstRoute));
    host.appendChild(wv);
    wvRef.current = wv;

    // Full navigations discard inserted CSS. Keep the new page out of view
    // until its sidebar is hidden, even when navigating twice in quick succession.
    let doc = 0;
    const mark = markSwap(wv, base);
    const theme = followGuestTheme(wv);
    const stopShortcuts = followAppShortcuts(wv);
    const applyZoom = () => {
      if (ready.current) wv.setZoomFactor(appZoom.getState() / 100);
    };
    const stopZoom = appZoom.subscribe(applyZoom);
    let returnFrame = 0;
    // Internal links can still point to the former standalone system pages.
    const redirect = (next: string) => {
      const route = routeOfUrl(next, base);
      const target = route && appDestination(route);
      if (!route || !target || target.tab === 'apps') return false;
      // The app router can publish a push and a replace for the same link.
      // Undo the settled entry once, without reloading an open business page.
      cancelAnimationFrame(returnFrame);
      returnFrame = requestAnimationFrame(() => {
        if (wv.getURL() !== next) return;
        onSystemLink(route);
        if (wv.canGoToOffset(-1)) wv.goToOffset(-1);
        else void wv.loadURL(appUrl(base, firstRoute)).catch(() => undefined);
      });
      return true;
    };

    const onStart = () => {
      setLoading(true);
      setFailure(null);
    };
    const onStop = () => {
      setLoading(false);
      setPending(null);
      syncHistory();
    };
    const onNavigate = (e: Electron.DidNavigateEvent) => {
      if (redirect(e.url)) return;
      doc += 1;
      wv.style.visibility = 'hidden';
      mark.fresh();
      if (ready.current) mark.sync(e.url);
      setUrl(e.url);
      setPending(null);
      syncHistory();
    };
    const onInPage = (e: Electron.DidNavigateInPageEvent) => {
      if (!e.isMainFrame || redirect(e.url)) return;
      if (ready.current) mark.sync(e.url);
      setUrl(e.url);
      syncHistory();
    };
    const onFail = (e: Electron.DidFailLoadEvent) => {
      if (!e.isMainFrame || e.errorCode === -3) return; // -3: superseded by another navigation
      setFailure({ url: e.validatedURL, message: `${e.errorDescription || 'load failed'} (${e.errorCode})` });
    };
    const onReady = () => {
      ready.current = true;
      applyZoom();
      const current = doc;
      const page = wv.getURL();
      void theme.apply().then(
        () => {
          // Inherit visibility so the live page also disappears behind Settings.
          if (current === doc) wv.style.removeProperty('visibility');
        },
        () => {
          if (current === doc) setFailure({ url: page, message: 'Could not prepare the embedded page.' });
        },
      );
      mark.sync(page);
      syncHistory();
    };

    wv.addEventListener('did-start-loading', onStart);
    wv.addEventListener('did-stop-loading', onStop);
    wv.addEventListener('did-navigate', onNavigate);
    wv.addEventListener('did-navigate-in-page', onInPage);
    wv.addEventListener('did-fail-load', onFail);
    wv.addEventListener('dom-ready', onReady);
    return () => {
      cancelAnimationFrame(returnFrame);
      theme.dispose();
      stopShortcuts();
      stopZoom();
      wv.removeEventListener('did-start-loading', onStart);
      wv.removeEventListener('did-stop-loading', onStop);
      wv.removeEventListener('did-navigate', onNavigate);
      wv.removeEventListener('did-navigate-in-page', onInPage);
      wv.removeEventListener('did-fail-load', onFail);
      wv.removeEventListener('dom-ready', onReady);
      wv.remove();
      wvRef.current = null;
      ready.current = false;
      doc += 1;
    };
  }, [base, firstRoute, onSystemLink, syncHistory]);

  const load = useCallback((target: string) => {
    const wv = wvRef.current;
    if (!wv) return;
    setFailure(null);
    if (ready.current) wv.loadURL(target).catch(() => undefined); // failures arrive as did-fail-load
    else wv.setAttribute('src', target);
  }, []);

  const go = useCallback(
    (route: string) => {
      setPending(route);
      load(appUrl(base, route));
    },
    [base, load],
  );

  useEffect(() => {
    if (nav.seq <= handledNav.current) return;
    handledNav.current = nav.seq;
    go(nav.route);
  }, [nav, go]);

  useEffect(() => {
    if (reloadSeq > 0 && ready.current) wvRef.current?.reload();
  }, [reloadSeq]);

  const railRoute = pending ?? routeOfUrl(url, base);
  let shown = url;
  try {
    const u = new URL(url);
    shown = `${u.pathname}${u.search}`;
  } catch {
    // keep the raw string
  }

  return (
    <div className="apps">
      {layer ? (
        <nav className="rail flex flex-col overflow-hidden" aria-label="FounderOS pages">
          <div className="layer-head">
            <span>Apps</span>
            <AppsCustomize onSettings={onSettings} />
          </div>
          {sections.length === 0 && (
            <p className="rail-empty" data-apps-empty="">
              All pages are hidden. Open Apps settings above to show them again.
            </p>
          )}
          <div className="-mx-1 min-h-0 overflow-y-auto overscroll-contain px-1 pb-1 [scrollbar-width:thin]">
            {sections.map((section) => (
              <div className="rail-section" key={section.id}>
                <div className="eyebrow">{section.label}</div>
                {section.apps.map((a) => (
                  <div className="rail-row" key={a.route}>
                    <button
                      type="button"
                      className="rail-item"
                      data-app-route={a.route}
                      aria-current={railRoute === a.route ? 'page' : undefined}
                      onClick={() => go(a.route)}
                    >
                      <PageIcon route={a.route} />
                      <span>{a.label}</span>
                    </button>
                    <button
                      type="button"
                      className="rail-card"
                      data-app-card={a.route}
                      aria-label={`Open ${a.label} as a card in Build`}
                      title={`Open ${a.label} as a card in Build`}
                      onClick={() => onCard(a)}
                    >
                      <LayoutGrid />
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </nav>
      ) : null}
      <div className="apps-main">
        <div className="apps-bar">
          <button type="button" className="btn btn-icon" aria-label="Back" disabled={!history.back} onClick={() => wvRef.current?.goBack()}>
            <ArrowLeft size={14} />
          </button>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="Forward"
            disabled={!history.forward}
            onClick={() => wvRef.current?.goForward()}
          >
            <ArrowRight size={14} />
          </button>
          {loading ? (
            <button type="button" className="btn btn-icon" aria-label="Stop" onClick={() => wvRef.current?.stop()}>
              <X size={14} />
            </button>
          ) : (
            <button type="button" className="btn btn-icon" aria-label="Reload" onClick={() => wvRef.current?.reload()}>
              <RotateCw size={14} />
            </button>
          )}
          <div className="apps-url" title={url === CONTENT_URL ? 'The interface runs on this Mac. Edits use the shared calendar.' : url}>
            {url === CONTENT_URL ? 'Content OS · Local' : shown}
          </div>
          {loading && <span className="eyebrow">Loading</span>}
          <div className="apps-zoom" role="group" aria-label="App zoom">
            <button type="button" data-app-zoom-out aria-label="Zoom out" title="Zoom out"
              disabled={zoom <= APP_ZOOM.min} onClick={() => appZoom.setState(zoom - APP_ZOOM.step)}>
              <Minus size={14} />
            </button>
            <button type="button" data-app-zoom-reset title={`Reset app zoom to ${APP_ZOOM.initial}%`}
              aria-label={`App zoom ${zoom}%. Reset to ${APP_ZOOM.initial}%`} onClick={() => appZoom.setState(APP_ZOOM.initial)}>
              {zoom}%
            </button>
            <button type="button" data-app-zoom-in aria-label="Zoom in" title="Zoom in"
              disabled={zoom >= APP_ZOOM.max} onClick={() => appZoom.setState(zoom + APP_ZOOM.step)}>
              <Plus size={14} />
            </button>
          </div>
          {url !== CONTENT_URL && <button type="button" className="btn" onClick={() => void founderos.openExternal(url)}>
            Open in browser
          </button>}
        </div>
        <div className="apps-view">
          {/* React never renders into this host; the webview is appended by hand. */}
          <div className="apps-webview-host" ref={hostRef} />
          {failure && (
            <div className="apps-error" role="alert">
              <div className="label tone-err">Could not load this page</div>
              <div className="msg">{failure.message}</div>
              <div className="msg dim">{failure.url}</div>
              <button type="button" className="btn" onClick={() => load(failure.url)}>
                Retry
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
