import { createFileRoute } from '@tanstack/react-router';
import { ThisMacScreen } from '@/modules/compute/this-mac';

/** /compute/this-mac (W13-18): This Mac's terminal and editor, local operator only. */
export const Route = createFileRoute('/compute/this-mac')({
  // This Mac's own shell and files: no connection.
  staticData: { connections: [] },
  component: ThisMacScreen,
});
