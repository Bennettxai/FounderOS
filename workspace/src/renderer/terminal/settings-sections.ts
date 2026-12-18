import {
  Beaker, Bell, Blocks, Building2, ChartNoAxesColumn, Cloud, CreditCard, FileText, Folder, GitBranch, Globe,
  KeyRound, Keyboard, LayoutGrid, LockKeyhole, Monitor, Paintbrush, Puzzle, Settings, ShieldCheck, SlidersHorizontal, Smartphone,
  SquareTerminal, User, Users, Waypoints, type LucideIcon,
} from 'lucide-react';
import { PARADEV_SETTINGS, type ParadevSettingsSection } from '../../shared/channels';

// Paradev section keys retain its native route names for Notifications and Remote Access.
type Section = { group: string; label: string; icon: LucideIcon; detail: string; keywords?: string };
const personal = 'Personal';
const workflow = 'Editor & Workflow';
const org = 'Organization';
const system = 'System';
const hardware = ['cpu', 'gpu', 'ram', 'hardware', 'memory', 'machine', 'resources', 'graphics', 'cores', 'load', 'processes', 'uptime'];
const terms = (query: string) => query.toLowerCase().split(/[\s,/]+/);

export type SettingsArea = 'build' | 'terminal' | 'apps' | 'system';
type SettingsSection = ParadevSettingsSection | 'build-plugins';
export type SettingsView = SettingsSection | 'machine' | SettingsArea;

const areas: SettingsArea[] = ['apps', 'terminal', 'build', 'system'];

export function settingsArea(page: SettingsView): SettingsArea {
  if (page === 'build-plugins') return 'build';
  if (page === 'apps' || page === 'build') return page;
  if (page === 'system' || page === 'usage' || page === 'machine' || page === 'appearance' || page === 'hosts'
    || sections[page].group === system) return 'system';
  return 'terminal';
}

function matches(id: Exclude<SettingsView, 'machine'>, words: string[]) {
  const { group, label, detail, keywords } = sections[id];
  const text = [settingsArea(id), group, label, detail, keywords].join(' ').toLowerCase();
  return words.every(word => text.includes(word));
}

export function settingsAreasFor(query: string) {
  const words = terms(query);
  return areas.filter(id => matches(id, words));
}

export function settingsDestination(section: SettingsView, query: string): SettingsView {
  return section === 'usage' && terms(query).some(term => hardware.includes(term)) ? 'machine' : section;
}

export const sections: Record<Exclude<SettingsView, 'machine'>, Section> = {
  apps: { group: 'FounderOS', label: 'Apps', icon: Blocks, detail: 'Customize the Apps sidebar.',
    keywords: 'operator rename hide show pages labels groups' },
  build: { group: 'FounderOS', label: 'Build', icon: LayoutGrid, detail: 'Adjust the canvas and chat prompts.',
    keywords: 'dot grid snap cards magnet align orbit light animation theme transparency' },
  'build-plugins': { group: 'Build', label: 'Plugins', icon: Puzzle, detail: 'Browse Claude Code and Codex plugins on this Mac.',
    keywords: 'doop design figma mcp marketplace' },
  system: { group: 'FounderOS', label: 'System', icon: Settings, detail: 'Connections and analytics.' },

  account: { group: personal, label: 'Account', icon: User, detail: 'Edit your Paradev profile or sign out.' },
  appearance: { group: personal, label: 'Appearance', icon: Paintbrush, detail: 'Set the glass and wallpaper across FounderOS, and adjust terminal text.',
    keywords: 'theme FounderOS photo wallpaper color tint light dark window transparency opacity font size blink cursor shape' },
  ringtones: { group: personal, label: 'Notifications', icon: Bell, detail: 'Choose which messages trigger notifications and the sound that plays when tasks finish.',
    keywords: 'ringer ringtone alerts' },
  usage: { group: personal, label: 'Usage', icon: ChartNoAxesColumn, detail: 'Check plan limits and machine resources.',
    keywords: 'tokens cost accounts quota ' + hardware.join(' ') },
  mobile: { group: personal, label: 'Mobile', icon: Smartphone, detail: 'Get the mobile app and connect your phone to this computer.' },

  behavior: { group: workflow, label: 'General', icon: SlidersHorizontal, detail: 'Set the default behavior for Paradev workspaces.', keywords: 'sidebar' },
  keyboard: { group: workflow, label: 'Keyboard', icon: Keyboard, detail: 'Customize shortcuts in Paradev.', keywords: 'hotkeys key bindings' },
  git: { group: workflow, label: 'Git & Worktrees', icon: GitBranch, detail: 'Set branch and worktree defaults for new workspaces.',
    keywords: 'changes scope uncommitted folders list' },
  agents: { group: workflow, label: 'Agent commands', icon: Waypoints, detail: 'Configure the commands Paradev runs to start agents.', keywords: 'claude codex' },
  terminal: { group: workflow, label: 'Terminal', icon: SquareTerminal, detail: 'Manage shell preferences and custom presets in Paradev.',
    keywords: 'launcher bar customize labels icons split tab' },
  files: { group: workflow, label: 'Files & Editor', icon: FileText, detail: 'Manage files and editor preferences in Paradev.', keywords: 'diff split unified panel' },
  browser: { group: workflow, label: 'Browser', icon: Globe, detail: 'Choose how the Paradev browser handles links and browsing sessions.' },

  organization: { group: org, label: 'Organization', icon: Building2, detail: 'Manage your Paradev organization’s name, branding and members.' },
  teams: { group: org, label: 'Teams', icon: Users, detail: 'Manage team members and the task key for each team.' },
  projects: { group: org, label: 'Projects', icon: Folder, detail: 'Manage project settings and recover recently deleted projects.', keywords: 'repositories workspaces' },
  hosts: { group: org, label: 'Hosts', icon: Monitor, detail: 'Manage existing hosts or set up a new host over SSH.', keywords: 'devices machine hardware resources' },
  integrations: { group: org, label: 'Integrations', icon: Blocks, detail: 'Connect external services and sync data with Paradev.', keywords: 'connections' },
  plugins: { group: org, label: 'Plugins', icon: Puzzle, detail: 'Add repositories and sync plugins for your organization.' },
  billing: { group: org, label: 'Billing', icon: CreditCard, detail: 'Review your plan, update payment details and view invoices.' },
  'cloud-usage': { group: org, label: 'Cloud usage', icon: Cloud, detail: 'Review cloud usage for the selected billing period.' },
  'api-keys': { group: org, label: 'API keys', icon: KeyRound, detail: 'Generate and manage API keys for Paradev integrations.' },

  security: { group: system, label: 'Remote Access', icon: LockKeyhole, detail: 'Control remote access to this computer from other devices.', keywords: 'security' },
  permissions: { group: system, label: 'Permissions', icon: ShieldCheck, detail: 'Review the system permissions granted to Paradev.' },
  experimental: { group: system, label: 'Experimental', icon: Beaker, detail: 'Try early access features and previews in Paradev.', keywords: 'beta' },
};

export function settingsFor(query: string, area: SettingsArea = 'terminal') {
  const words = terms(query);
  const groups = new Map<string, SettingsSection[]>();
  const idsToSearch: readonly SettingsSection[] = area === 'build' || query.trim() ? ['build-plugins', ...PARADEV_SETTINGS] : PARADEV_SETTINGS;
  for (const id of idsToSearch) {
    if (!query.trim() && area !== 'terminal' && settingsArea(id) !== area) continue;
    if (!matches(id, words)) continue;
    const { group } = sections[id];
    const ids = groups.get(group);
    if (ids) ids.push(id);
    else groups.set(group, [id]);
  }
  return [...groups];
}
