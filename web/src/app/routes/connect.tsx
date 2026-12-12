import * as React from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorLine } from '@/components/ui/error-line';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { BrandMark } from '../shell/brand-mark';

/**
 * `/connect`, "FounderOS can't reach your server" (W02-19, CR16). The
 * packaged app loads the web app from the server it talks to (D9); when the
 * main process's start-up check fails, it shows this page from the package's
 * own build over app://localhost, with the reason, the server and the real
 * error in the query. Retry asks main to check again (window.fos.server.retry),
 * and main loads the server's page when it passes. Nothing here calls the API:
 * there may be no server at all.
 *
 * W15-08: the address form. A packaged app opened from Finder has no
 * environment, so this is where it learns a hosted server's address. Test
 * asks main to check the address (GET /health, then the web app); Save asks
 * main to keep it (<userData>/server.json) and open the window on it. Main
 * refuses anything but https, or http on this Mac, and FOUNDEROS_API_URL
 * wins over a saved address.
 */
const connectSearch = z.object({
  reason: z.enum(['unreachable', 'no_web', 'starting']).catch('unreachable'),
  server: z.string().max(500).optional().catch(undefined),
  error: z.string().max(500).optional().catch(undefined),
});

type Reason = z.infer<typeof connectSearch>['reason'];

export const REASON_TEXT: Record<Reason, { title: string; body: string }> = {
  unreachable: {
    title: "FounderOS can't reach your server",
    body: 'Nothing answered at this address. Check that the server is running and that the address is right, then try again.',
  },
  no_web: {
    title: "Your server isn't serving FounderOS",
    body: 'The server answered, but it has no web app to show. Start it with FOS_WEB_DIR pointing at the web build (make fos-app does this), then try again.',
  },
  starting: {
    title: 'Your FounderOS server is starting',
    body: 'The local server is still coming up. This page moves on by itself once it answers.',
  },
};

type RetryResult = { ok: true } | { ok: false; reason: Reason; error: string; server: string };
type ServerInfo = { url: string; source: 'env' | 'file' | 'default'; defaultUrl: string };
type TestResult = { ok: true; url: string } | { ok: false; reason: 'invalid' | 'unreachable' | 'no_web'; error: string };
type SetResult = { ok: true; url: string; active: string; envWins: boolean } | { ok: false; error: string };
type ServerBridge = {
  retry?: () => Promise<RetryResult>;
  get?: () => Promise<ServerInfo>;
  test?: (url: string) => Promise<TestResult>;
  set?: (url: string) => Promise<SetResult>;
};

const SOURCE_TEXT: Record<ServerInfo['source'], string> = {
  env: 'Set by FOUNDEROS_API_URL, which wins over a saved address.',
  file: 'The address you saved.',
  default: 'The default: the FounderOS server on this Mac.',
};

const TEST_TEXT: Record<Exclude<TestResult, { ok: true }>['reason'], string> = {
  invalid: '',
  unreachable: 'Nothing answered at that address.',
  no_web: 'That server answered, but it has no FounderOS web app.',
};

function serverBridge(): ServerBridge | undefined {
  return (globalThis as { fos?: { server?: ServerBridge } }).fos?.server;
}

export const Route = createFileRoute('/connect')({
  // No server, so no connections to read.
  staticData: { connections: [] },
  validateSearch: connectSearch,
  component: ConnectPage,
});

function ConnectPage() {
  const initial = Route.useSearch();
  const [state, setState] = React.useState({ reason: initial.reason, server: initial.server, error: initial.error });
  const [busy, setBusy] = React.useState(false);
  const [retryError, setRetryError] = React.useState<string | null>(null);
  const bridge = serverBridge();
  const text = REASON_TEXT[state.reason];
  const [info, setInfo] = React.useState<ServerInfo | null>(null);
  const [address, setAddress] = React.useState(initial.server ?? '');
  const [addressBusy, setAddressBusy] = React.useState<'test' | 'save' | null>(null);
  const [addressNote, setAddressNote] = React.useState<{ ok: boolean; text: string } | null>(null);

  React.useEffect(() => {
    let live = true;
    bridge?.get?.().then(
      (i) => {
        if (!live) return;
        setInfo(i);
        setAddress((a) => a || i.url);
      },
      () => {},
    );
    return () => {
      live = false;
    };
    // The bridge is fixed for the page's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const testAddress = async () => {
    if (!bridge?.test) return;
    setAddressBusy('test');
    setAddressNote(null);
    try {
      const r = await bridge.test(address);
      setAddressNote(r.ok ? { ok: true, text: `FounderOS answered at ${r.url}.` } : { ok: false, text: [TEST_TEXT[r.reason], r.error].filter(Boolean).join(' ') });
    } catch (err) {
      setAddressNote({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setAddressBusy(null);
    }
  };

  const saveAddress = async () => {
    if (!bridge?.set) return;
    setAddressBusy('save');
    setAddressNote(null);
    try {
      const r = await bridge.set(address);
      // On success without the env, main opens the window on the new server
      // and this page goes away.
      if (!r.ok) setAddressNote({ ok: false, text: r.error });
      else if (r.envWins) setAddressNote({ ok: true, text: `Saved. FOUNDEROS_API_URL is set to ${r.active}, so the app keeps using that until it's unset.` });
    } catch (err) {
      setAddressNote({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setAddressBusy(null);
    }
  };

  const retry = async () => {
    if (!bridge?.retry) return;
    setBusy(true);
    setRetryError(null);
    try {
      const result = await bridge.retry();
      // On success main loads the server's page and this one goes away.
      if (!result.ok) setState({ reason: result.reason, server: result.server, error: result.error });
    } catch (err) {
      setRetryError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page className="min-h-dvh max-w-[520px] justify-center" data-testid="connect-page" data-reason={state.reason}>
      <BrandMark size={32} />
      <PageHeader title={text.title} caption={text.body} />
      <PageBody>
        {/* One stable child: the address card comes and goes with the bridge (W03-05). */}
        <div className="grid gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Server</CardTitle>
              <CardDescription data-testid="connect-server" className="break-all font-mono">
                {state.server ?? 'No address'}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {state.error ? (
                <ErrorLine data-testid="connect-error" className="break-all">
                  {state.error}
                </ErrorLine>
              ) : null}
              {retryError ? <ErrorLine live>{retryError}</ErrorLine> : null}
              {bridge?.retry ? (
                <Button data-testid="connect-retry" variant="primary" size="lg" busy={busy} className="w-full" onClick={() => void retry()}>
                  Try again
                </Button>
              ) : (
                <p className="m-0 text-cap text-g-muted">Open FounderOS from the desktop app to try again.</p>
              )}
            </CardContent>
          </Card>
          {bridge?.set && bridge.test ? (
            <Card data-testid="connect-address">
              <CardHeader>
                <CardTitle>Connect to another server</CardTitle>
                <CardDescription>The address of your FounderOS server, such as https://app.yourdomain.com.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <form
                  className="flex flex-col gap-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void saveAddress();
                  }}
                >
                  <Field>
                    <FieldLabel>Server address</FieldLabel>
                    <Input
                      data-testid="connect-address-input"
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder="https://app.yourdomain.com"
                      inputMode="url"
                      autoComplete="url"
                      spellCheck={false}
                      invalid={addressNote ? !addressNote.ok : undefined}
                    />
                    {info ? <FieldDescription data-testid="connect-address-source">{SOURCE_TEXT[info.source]}</FieldDescription> : null}
                  </Field>
                  {addressNote ? (
                    addressNote.ok ? (
                      <p data-testid="connect-address-note" className="m-0 break-all text-cap text-g-muted">
                        {addressNote.text}
                      </p>
                    ) : (
                      <ErrorLine data-testid="connect-address-error" live className="break-all">
                        {addressNote.text}
                      </ErrorLine>
                    )
                  ) : null}
                  <div className="flex gap-3">
                    <Button
                      data-testid="connect-address-test"
                      type="button"
                      variant="ghost"
                      busy={addressBusy === 'test'}
                      disabled={!address.trim() || addressBusy !== null}
                      className="flex-1"
                      onClick={() => void testAddress()}
                    >
                      Test
                    </Button>
                    <Button
                      data-testid="connect-address-save"
                      type="submit"
                      variant="secondary"
                      busy={addressBusy === 'save'}
                      disabled={!address.trim() || addressBusy !== null}
                      className="flex-1"
                    >
                      Save and connect
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </PageBody>
    </Page>
  );
}
