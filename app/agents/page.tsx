import Link from 'next/link';
import { Slab, SlabTitle, SlabCard, PILL } from '@/founderos/components/slab';
import { AgentsTabs } from '@/founderos/components/AgentsTabs';

export const dynamic = 'force-dynamic';

/**
 * /agents, completely de-larped (Alex, 2026-08-07: "I need to use this"):
 * the seeded roster cards, fake-tool-block chats, seeded stats/crons/cost
 * analysis are gone. What remains is real: the agent files waiting on the
 * operator, every deliverable the agents wrote, and the Hermes worker-pool
 * dashboard tab.
 *
 * 2026-09-24: the page wears the Brand Deals slab (components/slab). The tab
 * card keeps one viewport of height; anything long scrolls inside its tab.
 */
export default function AgentsPage() {
  return (
    <Slab>
      <SlabTitle
        eyebrow="runtime"
        title="Real Agents"
        meta="needs you · deliverables · Hermes worker pool"
        right={
          <Link href="/workflows" className={PILL}>
            Workflows
          </Link>
        }
      />

      <SlabCard i={1} className="p-5">
        <div className="flex flex-col xl:h-[calc(100dvh-12rem)]">
          <AgentsTabs hermesUrl={process.env.HERMES_DASH_URL ?? 'https://os.example.internal:9000'} />
        </div>
      </SlabCard>
    </Slab>
  );
}
