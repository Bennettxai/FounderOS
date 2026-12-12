import { createFileRoute, redirect } from '@tanstack/react-router';

/** `/brain/tree` (2.0's Knowledge tree tab) is the Brain page now (W06-23). */
export const Route = createFileRoute('/brain/tree')({
  beforeLoad: () => {
    throw redirect({ to: '/brain', replace: true });
  },
});
