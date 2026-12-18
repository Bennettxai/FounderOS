import { Dialog } from '@base-ui/react/dialog';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { MainSidebar } from '../src/renderer/shell/MainSidebar';
import { MachineProvider } from '../src/renderer/machines/Machines';
import { UsageProvider } from '../src/renderer/shell/UsageCenter';
import { SettingsScreen } from '../src/renderer/terminal/TerminalSettings';
import * as pictures from '../src/renderer/terminal/ProjectAvatar';
import { settingsDestination, type SettingsView } from '../src/renderer/terminal/settings-sections';
import { PARADEV_SETTINGS, TAB_IDS } from '../src/shared/channels';

vi.mock('../src/renderer/api', () => ({ founderos: {}, isMac: true }));

function screen(page: SettingsView, query = '', listedBy: 'paradev' | 'git-worktree' = 'paradev') {
  const content = createElement(SettingsScreen, {
    page, query, onQuery() {}, onSelect() {}, onLayer() {}, onRefresh() {}, onApp() {}, onDevice() {}, onPluginShell() {}, layer: true,
    devices: {
      hosts: [
        { id: 'a', name: 'Work laptop', local: true, online: true },
        { id: 'b', name: 'Studio', local: false, online: false },
      ], selected: null, reading: false, error: null,
    },
    workspaces: [{ id: '1', name: '💻 UI', projectName: 'Design', path: '/example', cwd: 'home', listedBy }],
  });
  return renderToStaticMarkup(createElement(UsageProvider, { children: createElement(Dialog.Root, {}, content) }));
}

const sections = (html: string) => [...html.matchAll(/data-settings-section="([^"]+)"/g)].map(m => m[1]);

describe('FounderOS settings', () => {
  test('Build has a dedicated searchable plugin library with Doop and preserves the Paradev page', () => {
    expect(sections(screen('build'))).toEqual(['build-plugins']);
    expect(sections(screen('system', 'doop'))).toEqual(['build-plugins']);
    const library = screen('build-plugins');
    expect(library).toContain('data-settings-area="build" aria-pressed="true"');
    for (const label of ['Search plugins', 'Doop', 'Figma', 'Notion', 'Linear', 'Claude', 'Codex']) expect(library).toContain(label);
    expect(library).not.toContain('data-paradev-settings');
    expect(screen('plugins')).toContain('data-paradev-settings');
  });

  test.each(['build', 'appearance', 'system'] as const)('the shared theme has two sliders in %s', page => {
    const html = screen(page);
    expect(html).toContain('data-theme-preview');
    expect(html).toContain('data-theme-photo');
    expect(html).toContain('data-theme-color');
    for (const id of ['window-transparency', 'window-shade']) expect(html.split('id="' + id + '"')).toHaveLength(2);
  });

  test('every settings page gives direct access to the four areas', () => {
    for (const page of ['terminal', 'apps', 'build', 'system'] as const) {
      const html = screen(page);
      expect([...html.matchAll(/data-settings-area="([^"]+)"/g)].map(m => m[1])).toEqual(['apps', 'terminal', 'build', 'system']);
      expect(html).toContain('data-settings-page="' + page + '"');
      if (page !== 'terminal') expect(html).not.toContain('data-paradev-settings');
    }
  });

  test('Apps uses the sidebar editor and Build has real canvas preferences', () => {
    const apps = screen('apps');
    expect(apps).toContain('data-app-option="/comms"');
    expect(apps).toContain('Name for Comms');
    const build = screen('build');
    expect(build.match(/role="switch"/g)).toHaveLength(3);
    for (const label of ['Show dot grid', 'Snap to card edges', 'Chat orbit light']) expect(build).toContain(label);
  });

  test('System offers the native usage, hardware and appearance panels alongside the two web destinations', () => {
    const html = screen('system');
    for (const name of ['Usage', 'Machine resources', 'Appearance', 'Window transparency', 'Connections', 'Analytics']) expect(html).toContain(name);
    expect([...html.matchAll(/data-settings-route="([^"]+)"/g)].map(m => m[1])).toEqual(['/integrations', '/analytics']);
    expect(html).not.toMatch(/Personas|Doctor|Blueprint|\/usage/);
  });

  test('all system controls stay reachable from System, including permissions and remote access', () => {
    expect(sections(screen('system'))).toEqual(['appearance', 'usage', 'hosts', 'security', 'permissions', 'experimental']);
    expect(screen('permissions')).toMatch(/data-settings-area="system" aria-pressed="true"/);
    expect(sections(screen('terminal'))).toEqual(PARADEV_SETTINGS);
  });

  test('Projects passes the current listing to the avatar loader for both worktrees and Paradev', () => {
    const loader = vi.spyOn(pictures, 'useProjectAvatars');
    try {
      for (const source of ['git-worktree', 'paradev'] as const) {
        screen('projects', '', source);
        expect(loader).toHaveBeenLastCalledWith([expect.objectContaining({ listedBy: source })], undefined);
      }
    } finally { loader.mockRestore(); }
  });
  test.each(TAB_IDS)('settings stay available from %s with its sidebar folded', tab => {
    const sidebar = createElement(MainSidebar, {
      config: {
        baseUrl: 'https://example.test', baseUrlSource: 'default', baseUrlWarning: null, home: '/home', repoPath: null,
        chatCwd: '/home', platform: 'darwin', smoke: true, versions: { app: '1', electron: '1', chrome: '1', node: '22' },
      },
      nav: { tab, layer: false }, onPress() {}, onSettings() {},
    });
    const html = renderToStaticMarkup(createElement(UsageProvider, { children: createElement(MachineProvider, {
      active: true, computers: tab === 'computers', reloadSeq: 0, onPlace() {}, onComputers() {}, children: sidebar,
    }) }));
    expect(html).toContain('data-miosa-meter');
    expect([...html.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1])).toEqual(TAB_IDS);
    expect(html).toContain(`data-tab="${tab}" data-tab-selected="true" aria-current="page"`);
    expect(html.split('data-tab="memory"')[1]?.split('</button>')[0]).toMatch(/>Memory<.*>⌘6</);
    expect(html).toContain('data-settings-trigger');
    expect(html).toContain('class="founderos-mark ');
    expect(html).toContain('Settings');
    expect(html).toContain('⌘,');
  });

  test('the rail does not offer Settings until the app has a terminal configuration', () => {
    const html = renderToStaticMarkup(createElement(MainSidebar, {
      config: null, nav: { tab: 'terminal', layer: true }, onPress() {}, onSettings() {},
    }));
    expect(html).not.toContain('data-settings-trigger');
  });

  test('Back, search and Documentation surround the complete grouped navigation with one current page', () => {
    const html = screen('terminal');
    expect(sections(html)).toEqual(PARADEV_SETTINGS);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain('data-settings-page="terminal"');
    for (const name of ['Back', 'Search settings', 'Personal', 'Editor &amp; Workflow', 'Organization', 'System', 'Documentation']) {
      expect(html).toContain(name);
    }
  });

  test('search matches every typed word across names and setting keywords, preserving the selected page', () => {
    expect(sections(screen('terminal', '  CPU   quota  '))).toEqual(['usage']);
    expect(sections(screen('terminal', 'hardware GPU RAM'))).toEqual(['usage']);
    expect(sections(screen('terminal', 'cursor font'))).toEqual(['appearance']);
    expect(sections(screen('terminal', 'photo wallpaper'))).toEqual(['appearance']);
    expect(sections(screen('terminal', 'ringer sound'))).toEqual(['ringtones']);
    expect(sections(screen('terminal', 'worktree'))).toContain('git');
    const none = screen('terminal', 'doesnotexist');
    expect(sections(none)).toEqual([]);
    expect(none).toContain('No matching settings');
    expect(none).toContain('data-settings-page="terminal"');
  });

  test('search finds new controls and the original terminal options from every area', () => {
    expect(screen('build', 'operator')).toContain('data-settings-area="apps"');
    expect(screen('apps', 'chat animation')).toContain('data-settings-area="build"');
    expect(sections(screen('apps', 'system usage'))).toContain('usage');
    expect(sections(screen('build', 'terminal keyboard'))).toContain('keyboard');
    expect(screen('terminal', 'rename apps')).toContain('data-settings-area="apps"');
    expect(screen('terminal', 'dot grid')).toContain('data-settings-area="build"');
    expect(screen('terminal', 'analytics')).toContain('data-settings-area="system"');
    expect(screen('terminal', 'analytics')).not.toContain('No matching settings');
    expect(sections(screen('build', 'cursor font'))).toEqual(['appearance']);
    expect(sections(screen('apps', 'hardware GPU RAM'))).toEqual(['usage']);
  });

  test('the launcher can be customized in place and the appearance panel exposes live controls', () => {
    const terminal = screen('terminal');
    for (const option of ['Move Codex up', 'Show Claude in bar', 'Split right', 'Icons only', 'Hide bar']) {
      expect(terminal).toContain(option);
    }
    const appearance = screen('appearance');
    for (const option of ['Window transparency', 'Font size', 'Cursor shape', 'Blink cursor']) {
      expect(appearance).toContain(option);
    }
  });

  test('hardware searches open machine resources and regular Usage opens plan data in the same settings view', () => {
    const hardware = screen(settingsDestination('usage', 'CPU GPU RAM'));
    expect(hardware).toContain('data-settings-page="usage"');
    expect(hardware).toMatch(/data-usage-resources="true" aria-pressed="true"/);
    expect(hardware).not.toContain('data-usage-close');
    expect(screen(settingsDestination('usage', 'token cost'))).toMatch(/data-usage-tokens="true" aria-pressed="true"/);
    expect(settingsDestination('hosts', 'machine')).toBe('hosts');
  });

  test('hosts, projects, shortcuts and agent commands use live app data', () => {
    const hosts = screen('hosts');
    for (const name of ['Work laptop', 'Studio', 'Offline', 'Machine resources', 'Refresh hosts']) expect(hosts).toContain(name);
    expect(hosts).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Work laptop/);
    expect(hosts).toMatch(/<button[^>]*disabled=""[^>]*>Studio/);
    const projects = screen('projects');
    expect(projects).toContain('Design');
    expect(projects).toContain('>D</span>');
    expect(projects).toContain('>UI<');
    expect(projects).not.toContain('💻');
    expect(screen('keyboard')).toContain('⌘D');
    expect(screen('agents')).toContain('codex');
  });

  test('users can check related local plans and devices before opening Paradev', () => {
    expect(screen('billing')).toContain('View plan limits');
    expect(screen('cloud-usage')).toContain('View token usage');
    expect(screen('mobile')).toContain('View connected hosts');
  });

  test('each external action names its own allowed Paradev destination', () => {
    for (const id of PARADEV_SETTINGS) {
      if (id === 'usage') continue;
      const html = screen(id);
      expect(html).toContain('data-paradev-settings="' + id + '"');
      expect(html).toContain('Open in Paradev');
    }
    expect(screen('files')).toContain('Split');
    expect(screen('git')).toContain('Uncommitted');
  });
});
