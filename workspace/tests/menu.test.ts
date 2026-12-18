import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, test } from 'vitest';
import type { MenuCommand } from '../src/shared/channels';
import { menuTemplate } from '../src/main/menu';

function flatten(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((i) => [i, ...(Array.isArray(i.submenu) ? flatten(i.submenu) : [])]);
}

function setup(isDev = false, isMac = true) {
  const sent: MenuCommand[] = [];
  const items = flatten(menuTemplate({ isMac, isDev, appName: 'FounderOS', send: (c) => sent.push(c) }));
  const byAccel = (accel: string) => items.find((i) => i.accelerator === accel);
  const click = (accel: string) => {
    const item = byAccel(accel);
    if (!item?.click) throw new Error(`no menu item for ${accel}`);
    (item.click as () => void)();
  };
  return { items, sent, byAccel, click };
}

describe('menuTemplate', () => {
  test('the app settings shortcut is labelled for every screen', () => {
    for (const mac of [true, false]) {
      const { click, sent, byAccel } = setup(false, mac);
      expect(byAccel('CmdOrCtrl+,')?.label).toBe('Settings…');
      click('CmdOrCtrl+,');
      expect(sent).toEqual([{ type: 'terminal-settings' }]);
    }
  });
  test('Cmd+6 opens Memory while Cmd+1 through 5 keep their existing screens', () => {
    const { click, sent } = setup();
    click('CmdOrCtrl+1');
    click('CmdOrCtrl+2');
    click('CmdOrCtrl+3');
    click('CmdOrCtrl+4');
    click('CmdOrCtrl+5');
    click('CmdOrCtrl+6');
    expect(sent).toEqual([
      { type: 'select-tab', tab: 'build' },
      { type: 'select-tab', tab: 'terminal' },
      { type: 'select-tab', tab: 'apps' },
      { type: 'select-tab', tab: 'agents' },
      { type: 'select-tab', tab: 'computers' },
      { type: 'select-tab', tab: 'memory' },
    ]);
  });

  test('Cmd+T opens a shell tab and Cmd+W closes the focused terminal pane, not the window', () => {
    const { click, sent, items, byAccel } = setup();
    click('CmdOrCtrl+T');
    click('CmdOrCtrl+W');
    expect(sent).toEqual([{ type: 'new-terminal' }, { type: 'close-terminal' }]);
    expect(byAccel('CmdOrCtrl+W')?.label).toBe('Close Pane');
    expect(items.find((i) => i.role === 'close')).toBeUndefined();
  });

  test('Cmd+D splits the pane to the right and Shift+Cmd+D splits it down', () => {
    const { click, sent, byAccel } = setup();
    click('CmdOrCtrl+D');
    click('CmdOrCtrl+Shift+D');
    expect(sent).toEqual([
      { type: 'split-terminal', direction: 'right' },
      { type: 'split-terminal', direction: 'down' },
    ]);
    expect(byAccel('CmdOrCtrl+D')?.label).toBe('Split Right');
    expect(byAccel('CmdOrCtrl+Shift+D')?.label).toBe('Split Down');
  });

  test('Cmd+] and Cmd+[ move to the next and the previous pane', () => {
    const { click, sent, byAccel } = setup();
    click('CmdOrCtrl+]');
    click('CmdOrCtrl+[');
    expect(sent).toEqual([
      { type: 'focus-pane', step: 'next' },
      { type: 'focus-pane', step: 'previous' },
    ]);
    expect(byAccel('CmdOrCtrl+]')?.label).toBe('Next Pane');
    expect(byAccel('CmdOrCtrl+[')?.label).toBe('Previous Pane');
  });

  test('off the Mac the pane keys take Shift, so Ctrl+D (end of input) and Ctrl+[ (Escape) still reach the shell', () => {
    const { click, sent, items } = setup(false, false);
    const accels = items.map((i) => i.accelerator);
    for (const taken of ['CmdOrCtrl+D', 'CmdOrCtrl+]', 'CmdOrCtrl+[', 'Ctrl+D', 'Ctrl+]', 'Ctrl+[']) expect(accels).not.toContain(taken);
    click('Ctrl+Shift+D');
    click('Ctrl+Shift+Alt+D');
    click('Ctrl+Shift+]');
    click('Ctrl+Shift+[');
    expect(sent).toEqual([
      { type: 'split-terminal', direction: 'right' },
      { type: 'split-terminal', direction: 'down' },
      { type: 'focus-pane', step: 'next' },
      { type: 'focus-pane', step: 'previous' },
    ]);
  });

  test('no two menu items share a shortcut', () => {
    for (const isMac of [true, false]) {
      const accels = setup(false, isMac)
        .items.map((i) => i.accelerator)
        .filter((a): a is string => typeof a === 'string');
      expect(new Set(accels).size).toBe(accels.length);
    }
  });

  test('the Edit menu makes copy and paste work in text fields and the terminal', () => {
    const roles = setup().items.map((i) => i.role);
    for (const role of ['copy', 'paste', 'cut', 'selectAll', 'undo', 'redo']) expect(roles).toContain(role);
  });

  test('Cmd+R reloads the open FounderOS page, never the app (that would end every terminal)', () => {
    const { click, sent, items } = setup();
    click('CmdOrCtrl+R');
    expect(sent).toEqual([{ type: 'reload-app' }]);
    expect(items.map((i) => i.role)).not.toContain('reload');
  });

  test('dev tools only in dev', () => {
    expect(setup(false).items.map((i) => i.role)).not.toContain('toggleDevTools');
    expect(setup(true).items.map((i) => i.role)).toContain('toggleDevTools');
  });
});
