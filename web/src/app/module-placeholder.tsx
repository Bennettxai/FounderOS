import { Card } from '@/components/ui/card';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Page, PageBody, PageHeader } from '@/components/ui/page';
import { navItem, type ModuleId } from './nav';

/**
 * The stand-in for a module screen that is not built yet. Library parts only
 * (page, card, empty); no data, no numbers, nothing that looks live.
 */
export function ModulePlaceholder({ module, what }: { module: ModuleId; what?: string }) {
  const item = navItem(module);
  const Icon = item.icon;
  const subject = what ?? item.label;
  return (
    <Page data-module={module}>
      <PageHeader title={item.label} />
      <PageBody>
        <Card>
          <Empty data-testid="module-placeholder">
            <EmptyHeader>
              <EmptyMedia>
                <Icon />
              </EmptyMedia>
              <EmptyTitle>{subject} isn't built yet</EmptyTitle>
              <EmptyDescription>This screen is a placeholder. Nothing here is live and no data is shown.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Card>
      </PageBody>
    </Page>
  );
}
