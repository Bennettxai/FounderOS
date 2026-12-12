import { Blocks, MessageCircle } from 'lucide-react';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import type { SnapshotBodyProps } from './canvas-bridge';

/**
 * The reserved kinds' bodies (P-apps.md §9, D52): WhatsApp chats and user
 * modules are research only in 2.2. Each shows the kind's icon, "Not
 * available yet" and one plain line. No actions, no timers, no request. The
 * server refuses to create them (CP-P5); the bodies exist so a layout
 * written by a later version still draws.
 */
export const RESERVED_LINES = {
  whatsapp: 'WhatsApp chats in a window are being researched.',
  user_module: 'Modules you add yourself are being researched.',
} as const;

export type ReservedKind = keyof typeof RESERVED_LINES;

export function ReservedBody({ kind }: { kind: ReservedKind }) {
  const Icon = kind === 'whatsapp' ? MessageCircle : Blocks;
  return (
    <Empty data-testid="reserved-body" data-reserved-kind={kind}>
      <EmptyHeader>
        <EmptyMedia>
          <Icon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>Not available yet</EmptyTitle>
        <EmptyDescription>{RESERVED_LINES[kind]}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

export function WhatsAppReserved(_: SnapshotBodyProps) {
  return <ReservedBody kind="whatsapp" />;
}

export function UserModuleReserved(_: SnapshotBodyProps) {
  return <ReservedBody kind="user_module" />;
}
