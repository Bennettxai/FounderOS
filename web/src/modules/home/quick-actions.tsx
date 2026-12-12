import { Bot, Clapperboard, Monitor } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Small } from '@/components/ui/typography';
import { SetupLink } from '@/modules/connections/public';
import type { HomePayload, QuickAction } from './api';
import { SAMPLE_REASON, SectionCard, useHome, useHrefNav } from './section-card';

const ICON: Record<QuickAction['id'], typeof Bot> = { make_computer: Monitor, add_agent: Bot, start_edit: Clapperboard };

/** Quick actions (§3.2): each a link into its module's flow; disabled with the provider's reason. */
export function QuickActionsCard({ section, onHide }: { section: HomePayload['sections']['quick_actions'] | undefined; onHide?: () => void }) {
  const { sample } = useHome();
  const nav = useHrefNav();
  const actions = section?.data?.actions ?? [];
  return (
    <SectionCard
      name="quick_actions"
      title="Quick actions"
      section={section}
      action={
        onHide ? (
          <Button size="sm" variant="ghost" onClick={onHide} disabled={sample} disabledReason={sample ? SAMPLE_REASON : undefined}>
            Hide
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-2">
        {actions.map((a) => {
          const Icon = ICON[a.id];
          const reason = sample ? SAMPLE_REASON : a.enabled ? undefined : (a.disabled_reason ?? 'Not available');
          if (reason) {
            return (
              <div key={a.id} className="flex flex-col gap-1" data-action={a.id} data-depends={a.setup?.slug}>
                <div className="flex items-center gap-2">
                <Tooltip>
                  <TooltipTrigger render={<span className="flex flex-1" />}>
                    <Button className="flex-1 justify-start" variant="outline" disabled disabledReason={reason}>
                      <Icon aria-hidden />
                      {a.label}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{reason}</TooltipContent>
                </Tooltip>
                {a.setup && !sample ? <SetupLink slug={a.setup.slug} hint={reason} returnTo="/" /> : null}
                </div>
                {a.setup && !sample ? <Small>Not set up: {reason}</Small> : null}
              </div>
            );
          }
          return (
            <Button key={a.id} className="justify-start" variant="outline" data-action={a.id} render={<a href={a.href} onClick={nav(a.href)} />} nativeButton={false}>
              <Icon aria-hidden />
              {a.label}
            </Button>
          );
        })}
      </div>
    </SectionCard>
  );
}
