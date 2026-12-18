import {
  BarChart3, Brain, CandlestickChart, Clapperboard, Cpu, Crosshair, Filter, Gauge, Handshake, Home,
  Layers, LayoutGrid, MessageSquare, Network, Plug, Share2, Sparkles, Stethoscope, Users, Wallet,
  Waypoints, Workflow, type LucideIcon,
} from 'lucide-react';

// Mirror lib/nav.ts here so React components stay out of the shared page data.
const PAGE_ICONS: Record<string, LucideIcon> = {
  '/': Home,
  '/comms': MessageSquare,
  '/funnel': Filter,
  '/workflows': Workflow,
  '/social': Share2,
  '/content': Clapperboard,
  '/brand-deals': Handshake,
  '/finances': Wallet,
  '/trading': CandlestickChart,
  '/clients': Users,
  '/crm': Users,
  '/adpilot': Crosshair,
  '/agents': Users,
  '/skills': Sparkles,
  '/org': Network,
  '/brain': Brain,
  '/doctor': Stethoscope,
  '/blueprint': Waypoints,
  '/integrations': Plug,
  '/usage': Gauge,
  '/analytics': BarChart3,
  '/personas': Layers,
};

export function PageIcon({ route, className }: { route: string; className?: string }) {
  const Icon = PAGE_ICONS[route] ?? LayoutGrid;
  return <Icon size={15} strokeWidth={1.7} aria-hidden="true" className={className} />;
}
