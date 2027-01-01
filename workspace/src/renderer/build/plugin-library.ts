import { ChartNoAxesCombined, Figma, Globe, Layers, Notebook, PenTool, Triangle, TriangleAlert } from 'lucide-react';
import { BuildPluginIdSchema, type BuildPlugin } from '../../shared/build-plugins';

export type Agent = BuildPlugin['agent'];

// These providers publish HTTP endpoints. No URL or command comes from a marketplace manifest.
export const connections = {
  doop: { name: 'Doop', icon: PenTool, description: 'Design with your agent on a shared canvas. Turn a prompt into editable screens and interactive prototypes.',
    url: 'https://doop.design/mcp', guide: 'https://doop.design/docs/get-started' },
  figma: { name: 'Figma', icon: Figma, description: 'Bring frames, components and design tokens into code.',
    url: 'https://mcp.figma.com/mcp', guide: 'https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/' },
  linear: { name: 'Linear', icon: Layers, description: 'Plan projects and update issues from your session.',
    url: 'https://mcp.linear.app/mcp', guide: 'https://linear.app/docs/mcp' },
  notion: { name: 'Notion', icon: Notebook, description: 'Find project notes and update workspace pages.',
    url: 'https://mcp.notion.com/mcp', guide: 'https://developers.notion.com/docs/get-started-with-mcp' },
  vercel: { name: 'Vercel', icon: Triangle, description: 'Inspect deployments, build errors and runtime logs.',
    url: 'https://mcp.vercel.com', guide: 'https://vercel.com/docs/agent-resources/vercel-mcp' },
  sentry: { name: 'Sentry', icon: TriangleAlert, description: 'Trace errors and investigate production issues.',
    url: 'https://mcp.sentry.dev/mcp', guide: 'https://mcp.sentry.dev/' },
  posthog: { name: 'PostHog', icon: ChartNoAxesCombined, description: 'Explore product events, funnels and feature flags.',
    url: 'https://mcp.posthog.com/mcp', guide: 'https://posthog.com/docs/model-context-protocol' },
  // Self-hosted, so there is no shared endpoint: the setup dialog asks for the address.
  brewser: { name: 'Brewser', icon: Globe, description: 'Use a browser on your own server together with your agent.',
    url: null, guide: 'https://brewser.dev/host' },
};

/** The MCP endpoint at a typed address, or null. The result goes into a shell command, so the host is plain characters only. */
export function ownServerUrl(address: string) {
  const url = URL.parse(address.trim());
  if (!url || url.username || url.password || !/^[a-z0-9.-]+(:\d+)?$/.test(url.host)) return null;
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  return url.protocol === 'https:' || (url.protocol === 'http:' && local) ? url.origin + '/mcp' : null;
}

export function pluginCommand(agent: Agent, id: string, address = '') {
  if (Object.hasOwn(connections, id)) {
    const url = connections[id as keyof typeof connections].url ?? ownServerUrl(address);
    if (!url) return null;
    return agent === 'codex' ? 'codex mcp add ' + id + ' --url ' + url
      : 'claude mcp add --scope user --transport http ' + id + ' ' + url;
  }
  if (!BuildPluginIdSchema.safeParse(id).success) return null;
  return (agent === 'codex' ? 'codex plugin add ' : 'claude plugin install ') + id;
}

export function matchingPlugins(plugins: BuildPlugin[], agent: Agent, query: string, installed: boolean) {
  const words = query.toLowerCase().trim().split(/\s+/);
  return plugins.filter(p => p.agent === agent && (!installed || p.installed) &&
    words.every(word => (p.id + ' ' + p.description).toLowerCase().includes(word)));
}
