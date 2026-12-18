/**
 * The app menu. Its accelerators work wherever focus is, including inside the
 * APPS webview and the terminal, which is why tab switching and the pane keys
 * live here rather than in a keydown listener. Cmd+W closes a terminal pane
 * (the tab with its last pane), not the window, and Cmd+R reloads the open
 * FounderOS page, never the app (that would end every terminal session).
 */
import type { MenuItemConstructorOptions } from 'electron';
import type { MenuCommand, TabId } from '../shared/channels';

export function menuTemplate(o: {
  isMac: boolean;
  isDev: boolean;
  appName: string;
  send: (cmd: MenuCommand) => void;
}): MenuItemConstructorOptions[] {
  const tab = (label: string, accelerator: string, id: TabId): MenuItemConstructorOptions => ({
    label,
    accelerator,
    click: () => o.send({ type: 'select-tab', tab: id }),
  });
  const sep: MenuItemConstructorOptions = { type: 'separator' };
  const settings: MenuItemConstructorOptions = {
    label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => o.send({ type: 'terminal-settings' }),
  };
  // The pane keys are Cmd+D, Cmd+] and Cmd+[ on the Mac. Off it the same chords
  // on Ctrl are end of input, the telnet escape and Escape, which a shell must
  // still get, so the pane keys take Shift there (and Alt where Shift is used).
  const paneKey = (mac: string, other: string) => (o.isMac ? mac : other);

  const appMenu: MenuItemConstructorOptions[] = o.isMac
    ? [
        {
          label: o.appName,
          submenu: [{ role: 'about' }, sep, settings, sep, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, sep, { role: 'quit' }],
        },
      ]
    : [];

  return [
    ...appMenu,
    {
      label: 'File',
      submenu: [
        { label: 'New Terminal Tab', accelerator: 'CmdOrCtrl+T', click: () => o.send({ type: 'new-terminal' }) },
        {
          label: 'Split Right',
          accelerator: paneKey('CmdOrCtrl+D', 'Ctrl+Shift+D'),
          click: () => o.send({ type: 'split-terminal', direction: 'right' }),
        },
        {
          label: 'Split Down',
          accelerator: paneKey('CmdOrCtrl+Shift+D', 'Ctrl+Shift+Alt+D'),
          click: () => o.send({ type: 'split-terminal', direction: 'down' }),
        },
        sep,
        { label: 'Close Pane', accelerator: 'CmdOrCtrl+W', click: () => o.send({ type: 'close-terminal' }) },
        ...(o.isMac ? [] : [sep, settings, sep, { role: 'quit' } as MenuItemConstructorOptions]),
      ],
    },
    {
      label: 'Edit',
      submenu: [{ role: 'undo' }, { role: 'redo' }, sep, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }],
    },
    {
      label: 'View',
      submenu: [
        tab('Build', 'CmdOrCtrl+1', 'build'),
        tab('Terminal', 'CmdOrCtrl+2', 'terminal'),
        tab('Apps', 'CmdOrCtrl+3', 'apps'),
        tab('Agents', 'CmdOrCtrl+4', 'agents'),
        tab('Memory', 'CmdOrCtrl+6', 'memory'),
        tab('Computers', 'CmdOrCtrl+5', 'computers'),
        sep,
        {
          label: 'Next Pane',
          accelerator: paneKey('CmdOrCtrl+]', 'Ctrl+Shift+]'),
          click: () => o.send({ type: 'focus-pane', step: 'next' }),
        },
        {
          label: 'Previous Pane',
          accelerator: paneKey('CmdOrCtrl+[', 'Ctrl+Shift+['),
          click: () => o.send({ type: 'focus-pane', step: 'previous' }),
        },
        sep,
        { label: 'Reload From FounderOS', accelerator: 'CmdOrCtrl+R', click: () => o.send({ type: 'reload-app' }) },
        sep,
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        sep,
        { role: 'togglefullscreen' },
        ...(o.isDev ? [sep, { role: 'toggleDevTools' } as MenuItemConstructorOptions] : []),
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, ...(o.isMac ? [sep, { role: 'front' } as MenuItemConstructorOptions] : [])],
    },
  ];
}
