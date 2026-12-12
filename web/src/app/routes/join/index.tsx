import { createFileRoute } from '@tanstack/react-router';
import { JoinPage } from '@/modules/settings/join';

/** /join: the invite summary and Accept (M12 §3.10). */
export const Route = createFileRoute('/join/')({
  component: JoinPage,
});
