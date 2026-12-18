/**
 * The page's only door to the main process: `window.founderos`, a narrow typed
 * API over named IPC channels. No Node, no ipcRenderer, no arbitrary channel
 * reaches the page. Runs sandboxed, so it imports nothing but electron (the
 * shared channels and media checks are bundled in; zod stays in main).
 */
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { CH, type FounderosApi, type MenuCommand, type PtyExitInfo } from '../shared/channels';
import type { ChatEvent } from '../shared/stream-json';
import { isMedia, MAX_PASTED_MEDIA_BYTES } from '../shared/terminal-media';

function listen<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const handler = (_e: IpcRendererEvent, ...args: unknown[]) => cb(...(args as A));
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const api: FounderosApi = {
  config: () => ipcRenderer.invoke(CH.config),
  org: () => ipcRenderer.invoke(CH.org),
  optimalMap: () => ipcRenderer.invoke(CH.optimalMap),
  revealMemory: id => ipcRenderer.invoke(CH.revealMemory, id),
  usage: () => ipcRenderer.invoke(CH.usage),
  usageHistory: days => ipcRenderer.invoke(CH.usageHistory, days),
  hardware: target => ipcRenderer.invoke(CH.hardware, target),
  hardwareSources: () => ipcRenderer.invoke(CH.hardwareSources),
  buildPlugins: () => ipcRenderer.invoke(CH.buildPlugins),
  machines: {
    usage: () => ipcRenderer.invoke(CH.machineUsage),
    list: () => ipcRenderer.invoke(CH.machineList),
    create: request => ipcRenderer.invoke(CH.machineCreate, request),
    act: request => ipcRenderer.invoke(CH.machineAct, request),
    preview: key => ipcRenderer.invoke(CH.machinePreview, key),
    activity: key => ipcRenderer.invoke(CH.machineActivity, key),
    macHost: host => ipcRenderer.invoke(CH.macHost, host),
    macSave: request => ipcRenderer.invoke(CH.macSave, request),
    macInstall: host => ipcRenderer.invoke(CH.macInstall, host),
  },
  openParadevSettings: section => ipcRenderer.invoke(CH.openParadevSettings, section),
  pty: {
    create: (req) => ipcRenderer.invoke(CH.ptyCreate, req),
    mediaPath: async file => {
      if (!isMedia(file)) throw new Error('Choose only photos or videos.');
      const path = webUtils.getPathForFile(file);
      if (path) return path;
      if (file.size > MAX_PASTED_MEDIA_BYTES) throw new Error('Choose files larger than 32 MB from disk.');
      return ipcRenderer.invoke(CH.ptyMedia, new Uint8Array(await file.arrayBuffer()));
    },
    write: (id, data) => ipcRenderer.send(CH.ptyWrite, { id, data }),
    resize: (id, cols, rows) => ipcRenderer.send(CH.ptyResize, { id, cols, rows }),
    kill: (id) => ipcRenderer.invoke(CH.ptyKill, { id }),
    onData: (cb) => listen<[string, string]>(CH.ptyData, cb),
    onExit: (cb) => listen<[string, PtyExitInfo]>(CH.ptyExit, cb),
  },
  chat: {
    status: () => ipcRenderer.invoke(CH.chatStatus),
    send: (req) => ipcRenderer.invoke(CH.chatSend, req),
    cancel: (runId) => ipcRenderer.invoke(CH.chatCancel, { runId }),
    onEvent: (cb) => listen<[string, ChatEvent]>(CH.chatEvent, cb),
  },
  workspaces: {
    list: () => ipcRenderer.invoke(CH.workspacesList),
    avatars: (hostId) => ipcRenderer.invoke(CH.workspacesAvatars, hostId),
    hosts: () => ipcRenderer.invoke(CH.workspacesHosts),
    remote: (hostId) => ipcRenderer.invoke(CH.workspacesRemote, hostId),
    createRemote: (input) => ipcRenderer.invoke(CH.workspacesCreateRemote, input),
    terminals: () => ipcRenderer.invoke(CH.workspacesTerminals),
    closeTerminal: (ref) => ipcRenderer.invoke(CH.workspacesCloseTerminal, ref),
    reveal: (root) => ipcRenderer.invoke(CH.workspacesReveal, { root }),
    openInParadev: (id) => ipcRenderer.invoke(CH.workspacesOpenInParadev, { id }),
  },
  git: {
    summary: (root) => ipcRenderer.invoke(CH.gitSummary, { root }),
    changes: (req) => ipcRenderer.invoke(CH.gitChanges, req),
    diff: (req) => ipcRenderer.invoke(CH.gitDiff, req),
  },
  files: {
    list: (req) => ipcRenderer.invoke(CH.filesList, req),
    read: (req) => ipcRenderer.invoke(CH.filesRead, req),
  },
  openExternal: (url) => ipcRenderer.invoke(CH.openExternal, { url }),
  onMenu: (cb) => listen<[MenuCommand]>(CH.menu, cb),
};

contextBridge.exposeInMainWorld('founderos', api);
