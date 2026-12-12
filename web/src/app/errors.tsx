import * as React from 'react';
import { Link, useRouter, type ErrorComponentProps } from '@tanstack/react-router';
import { RotateCcw, SearchX, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { ErrorLine } from '@/components/ui/error-line';
import { Page, PageBody } from '@/components/ui/page';
import { Spinner } from '@/components/ui/spinner';

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'An unexpected error stopped this screen.';
}

/** The error state: what broke, and a retry. Library parts only. */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void | Promise<void> }) {
  const [busy, setBusy] = React.useState(false);
  const retry = onRetry
    ? async () => {
        setBusy(true);
        try {
          await onRetry();
        } finally {
          setBusy(false);
        }
      }
    : undefined;
  return (
    <Page>
      <PageBody>
        <Card>
          <Empty kind="error" data-testid="error-state">
            <EmptyHeader>
              <EmptyMedia>
                <TriangleAlert />
              </EmptyMedia>
              <EmptyTitle>Something went wrong</EmptyTitle>
              <ErrorLine align="center" live>
                {messageOf(error)}
              </ErrorLine>
            </EmptyHeader>
            {retry ? (
              <EmptyContent>
                <Button onClick={retry} busy={busy}>
                  <RotateCcw />
                  Try again
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        </Card>
      </PageBody>
    </Page>
  );
}

/** Router `defaultErrorComponent`: a route's loader or render threw. */
export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <ErrorState
      error={error}
      onRetry={async () => {
        await router.invalidate();
        reset();
      }}
    />
  );
}

type BoundaryState = { error: unknown } | { error: null };

/** Catches anything that throws outside the router's own boundaries. */
export class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, BoundaryState> {
  override state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error: error ?? new Error('Unknown error') };
  }

  override componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error('FounderOS: unhandled UI error', error, info.componentStack);
  }

  override render() {
    if (this.state.error !== null) {
      return <ErrorState error={this.state.error} onRetry={() => this.setState({ error: null })} />;
    }
    return this.props.children;
  }
}

/** Router `defaultNotFoundComponent`. Switched-off modules land here too (§7.3). */
export function NotFound() {
  return (
    <Page>
      <PageBody>
        <Card>
          <Empty data-testid="not-found">
            <EmptyHeader>
              <EmptyMedia>
                <SearchX />
              </EmptyMedia>
              <EmptyTitle>Page not found</EmptyTitle>
              <EmptyDescription>There is no screen at this address.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button render={<Link to="/" />}>Go to Home</Button>
            </EmptyContent>
          </Empty>
        </Card>
      </PageBody>
    </Page>
  );
}

/** Router `defaultPendingComponent`, shown only when a route takes a while. */
export function RoutePending() {
  return (
    <Page>
      <PageBody>
        <Empty inline>
          <Spinner size="md" />
        </Empty>
      </PageBody>
    </Page>
  );
}
