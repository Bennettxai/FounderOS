import { createFileRoute } from '@tanstack/react-router';
import { computerQuery } from '@/modules/compute/api';
import { ComputerScreen } from '@/modules/compute/detail';
import { PhoneComputer } from '@/modules/compute/phone/compute';
import { usePhone } from '@/app/frame/phone/use-phone';

/** /compute/$computerId (M06 §3.2). */
export const Route = createFileRoute('/compute/$computerId')({
  staticData: { connections: ['miosa'] },
  loader: ({ context, params }) => void context.queryClient.prefetchQuery(computerQuery(params.computerId)),
  component: ComputerRoute,
});

function ComputerRoute() {
  const { computerId } = Route.useParams();
  return usePhone() ? <PhoneComputer id={computerId} /> : <ComputerScreen id={computerId} />;
}
