import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useFakes } from '@/lib/system';

/** `Fakes on` (SPEC §6.13) while the system report says any fake is on; nothing otherwise. */
export function FakesBadge({ workspaceId }: { workspaceId: string | null }) {
  const fakes = useFakes(workspaceId);
  if (!fakes.on) return null;
  const which = fakes.names.length ? `Fake services: ${fakes.names.join(', ')}.` : 'Fake services are answering.';
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Badge variant="outline" tone="warn" dot data-testid="fakes-badge" tabIndex={0} aria-label={fakes.names.length ? `Fakes on: ${fakes.names.join(', ')}` : 'Fakes on'}>
            Fakes on
          </Badge>
        }
      />
      <TooltipContent side="bottom">{which} Nothing they report is live.</TooltipContent>
    </Tooltip>
  );
}
