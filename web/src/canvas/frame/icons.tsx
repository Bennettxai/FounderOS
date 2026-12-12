import { AppWindow, Bot, Brain, Globe, LayoutGrid, MessageSquare, Monitor, Network, NotebookPen, PenLine, SquareTerminal, Table2, Video, Workflow, type LucideIcon } from 'lucide-react';
import type { WindowKind } from '../types';

/** Each kind's title-bar icon: a stroke icon, never a logo (SPEC run rule 2). */
const ICONS: Record<WindowKind, LucideIcon> = {
  agent_chat: MessageSquare,
  conductor: Workflow,
  terminal_local: SquareTerminal,
  terminal_cloud: SquareTerminal,
  browser_embed: Globe,
  browser_local: Globe,
  browser_cloud: Globe,
  computer: Monitor,
  canvas_board: PenLine,
  video: Video,
  notes: NotebookPen,
  table: Table2,
  module: AppWindow,
  widget: LayoutGrid,
  brain: Brain,
  agents: Bot,
  whatsapp: MessageSquare,
  user_module: Network,
};

export function KindIcon({ kind, className = 'cv-icon' }: { kind: WindowKind; className?: string }) {
  const Icon = ICONS[kind] ?? AppWindow;
  return <Icon aria-hidden className={className} data-window-icon={kind} />;
}
