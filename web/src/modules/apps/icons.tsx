import * as React from 'react';
import {
  AppWindow,
  Blocks,
  Bot,
  Brain,
  Clapperboard,
  Cpu,
  DraftingCompass,
  FlaskConical,
  Funnel,
  Gauge,
  House,
  MessageCircle,
  MessagesSquare,
  Monitor,
  Plug,
  Settings,
  Sparkles,
  TreeDeciduous,
  type LucideIcon,
} from 'lucide-react';

/** A manifest's icon id (K8 `icon`) as a stroke icon; unknown ids get a plain window. */
const ICONS: Record<string, LucideIcon> = {
  house: House,
  'messages-square': MessagesSquare,
  clapperboard: Clapperboard,
  'flask-conical': FlaskConical,
  funnel: Funnel,
  bot: Bot,
  sparkles: Sparkles,
  cpu: Cpu,
  monitor: Monitor,
  'tree-deciduous': TreeDeciduous,
  brain: Brain,
  plug: Plug,
  gauge: Gauge,
  'drafting-compass': DraftingCompass,
  settings: Settings,
  'message-circle': MessageCircle,
  blocks: Blocks,
};

export function iconFor(id: string): LucideIcon {
  return ICONS[id] ?? AppWindow;
}

/** A module's icon by id, as a stroke icon. */
export function AppIcon({ id, ...props }: { id: string } & React.ComponentProps<LucideIcon>) {
  return React.createElement(iconFor(id), props);
}
