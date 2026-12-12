import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { useAppsSync } from './sync';
import { AppsList } from './apps-list';

/** /apps: the drawer's list as a page (same model, same states, no drag). */
export function AppsPage() {
  useAppsSync();
  return (
    <Page data-module="apps">
      <PageHeader title="Apps" data-testid="apps-header" />
      <PageBody>
        <div className="mx-auto flex w-full max-w-[560px] flex-col">
          <AppsList variant="page" />
        </div>
      </PageBody>
    </Page>
  );
}
