import { createFileRoute } from '@tanstack/react-router';
import { skillQuery } from '@/modules/skills/api';
import { SkillPageScreen } from '@/modules/skills/page';

/** `/skills/:slug` (M08 §3.3): one skill's page. */
export const Route = createFileRoute('/skills/$slug')({
  staticData: { connections: ['optimalengine'] },
  loader: ({ context, params }) => {
    void context.queryClient.prefetchQuery(skillQuery(params.slug));
  },
  component: SkillRoute,
});

function SkillRoute() {
  const { slug } = Route.useParams();
  return <SkillPageScreen key={slug} slug={slug} />;
}
