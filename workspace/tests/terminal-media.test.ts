import { readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ClipboardEvent, DragEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import type { RendererContext } from '@superset/panes';
import { createTerminalMedia } from '../src/main/terminal-media';
import { mediaInput, mediaEvents, mediaAtPrompt } from '../src/renderer/terminal/media';
import { terminalPane, type PaneData } from '../src/renderer/terminal/pane-data';
import { PANE_REGISTRY } from '../src/renderer/terminal/pane-registry';
import type { FounderosApi } from '../src/shared/channels';

vi.mock('../src/renderer/api', () => ({ founderos: {}, isMac: true }));

const local = { cwd: 'home' } as const;
const photo = new File([], "B's $(date); shot.HEIC");
const movie = new File([], 'movie 1.mov', { type: 'video/quicktime' });
const pathFor = async (file: File) => '/Users/me/' + file.name;

test('discard a delayed attachment after Enter, input or leaving and returning to the same pane', async () => {
  const textarea = new EventTarget() as HTMLTextAreaElement;
  const dispose = vi.fn();
  let input: (data: string) => void = () => {};
  const term = { textarea, onData(fn: typeof input) { input = fn; return { dispose }; } };
  for (const event of ['keydown', 'blur', 'data', 'untouched']) {
    const pending = mediaAtPrompt(term, Promise.resolve('path'));
    if (event === 'data') input('\r');
    else if (event !== 'untouched') textarea.dispatchEvent(new Event(event));
    if (event === 'blur') textarea.dispatchEvent(new Event('focus'));
    expect(await pending).toBe(event === 'untouched' ? 'path' : undefined);
  }
  await expect(mediaAtPrompt(term, Promise.reject(Error('failed')))).rejects.toThrow('failed');
  expect(dispose).toHaveBeenCalledTimes(5);
});

test('the preload exposes only media paths and never copies large videos already on disk', async () => {
  let api!: FounderosApi;
  const video = new File([], 'video.mov');
  Object.defineProperty(video, 'size', { value: 1_000_000_000 });
  const notes = new File([], 'notes.txt');
  const paths = new Map([[notes, '/me/notes.txt'], [video, '/me/video.mov']]);
  vi.doMock('electron', () => ({
    contextBridge: { exposeInMainWorld: (_key: string, value: FounderosApi) => { api = value; } },
    webUtils: { getPathForFile: (file: File) => paths.get(file) ?? '' },
  }));
  try {
    await import('../src/preload/preload');
    await expect(api.pty.mediaPath(video)).resolves.toBe('/me/video.mov');
    await expect(api.pty.mediaPath(notes)).rejects.toThrow(/photo|video/i);
    paths.delete(video);
    await expect(api.pty.mediaPath(video)).rejects.toThrow(/disk/i);
  } finally {
    vi.doUnmock('electron');
  }
});

test('the Workspaces pane header offers a native photo and video picker only for local terminals', () => {
  function header(cwd: Parameters<typeof terminalPane>[1]) {
    const pane = { id: 'one', ...terminalPane('codex', cwd) };
    const context = { pane, actions: { focus() {} } } as RendererContext<PaneData>;
    return renderToStaticMarkup(PANE_REGISTRY.terminal!.renderHeaderExtras?.(context));
  }
  const html = header('repo');
  expect(html).toContain('aria-label="Attach photos or videos"');
  expect(html).toContain('type="file"');
  expect(html).toContain('multiple=""');
  expect(html).toContain('image/*,video/*');
  expect(header({ hostId: 'mini', workspaceId: 'ws' })).not.toContain('type="file"');
});

describe('terminal media input', () => {
  test('pastes ordered, shell-quoted paths as arguments without submitting, including on local Paradev', async () => {
    const paradev = { cwd: { root: '/work' }, attach: { workspaceId: 'ws', terminalId: 'one' } };
    for (const spec of [local, paradev]) {
      expect(await mediaInput(spec, [photo, movie], pathFor))
        .toBe(" '/Users/me/B'\\''s $(date); shot.HEIC' '/Users/me/movie 1.mov' ");
    }
  });

  test('rejects non-media and unsafe filenames before any text reaches xterm', async () => {
    for (const name of ['.env', 'file.jpg.sh', 'newline\n.png', 'enter\r.mp4', 'escape\x1b[201~.jpg', 'tab\t.mov']) {
      await expect(mediaInput(local, [photo, new File([], name)], pathFor)).rejects.toThrow();
    }
    for (const path of ['', 'relative.png', '/bad\nfolder/movie.mov']) {
      await expect(mediaInput(local, [movie], async () => path)).rejects.toThrow();
    }
  });

  test('an invalid batch stages no temporary files, including any valid images at the front', async () => {
    const requested: string[] = [];
    const resolve = async (file: File) => { requested.push(file.name); return pathFor(file); };
    await expect(mediaInput(local, [photo, new File([], 'notes.md')], resolve)).rejects.toThrow();
    await expect(mediaInput(local, Array(33).fill(photo), resolve)).rejects.toThrow();
    expect(requested).toEqual([]);
  });

  test('never resolves a file for a remote folder, bridge or machine', async () => {
    const calls: string[] = [];
    const resolve = async (file: File) => { calls.push(file.name); return pathFor(file); };
    for (const spec of [
      { ...local, machineKey: 'vm' },
      { ...local, attach: { hostId: 'mini', workspaceId: 'ws', terminalId: 'one' } },
      { cwd: { hostId: 'mini', workspaceId: 'ws' } },
    ]) await expect(mediaInput(spec, [photo], resolve)).rejects.toThrow(/local/i);
    expect(calls).toEqual([]);
  });

  test('captures files before xterm sees a text fallback, leaving ordinary paste and workspace drags alone', () => {
    const received: File[][] = [];
    const handlers = mediaEvents(files => received.push(files));
    const event = (files: File[]) => {
      const data = { files, types: files.length ? ['Files', 'text/plain'] : ['text/plain'], dropEffect: 'none' };
      return Object.assign(new Event('transfer', { cancelable: true }), { clipboardData: data, dataTransfer: data }) as unknown as ClipboardEvent & DragEvent;
    };
    const plain = event([]);
    const empty = new Event('transfer') as unknown as ClipboardEvent & DragEvent;
    handlers.onPasteCapture(empty);
    handlers.onDragOverCapture(empty);
    handlers.onDropCapture(empty);
    handlers.onPasteCapture(plain);
    handlers.onDragOverCapture(plain);
    handlers.onDropCapture(plain);
    expect(plain.defaultPrevented).toBe(false);
    expect(received).toHaveLength(0);
    const paste = event([photo]);
    handlers.onPasteCapture(paste);
    expect(paste.defaultPrevented).toBe(true);
    expect((paste as unknown as Event).cancelBubble).toBe(true);
    const drag = event([photo, movie]);
    handlers.onDragOverCapture(drag);
    expect(drag.defaultPrevented).toBe(true);
    expect(drag.dataTransfer.dropEffect).toBe('copy');
    handlers.onDropCapture(drag);
    expect(received).toEqual([[photo], [photo, movie]]);
  });
});

test('pathless images and videos get distinct, private temporary files that disappear on cleanup', async () => {
  const media = createTerminalMedia();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const mp4 = Buffer.from('\0\0\0\x18ftypisom0000isommp41');
  let folder: string;
  try {
    await expect(media.save(Buffer.from('a text file'))).rejects.toThrow();
    const [one, two, video] = await Promise.all([media.save(png), media.save(png), media.save(mp4)]);
    expect(one).not.toEqual(two);
    expect(one).toMatch(/\.png$/);
    expect(video).toMatch(/\.mp4$/);
    expect(await readFile(one)).toEqual(png);
    expect(await readFile(video)).toEqual(mp4);
    folder = dirname(one);
    expect((await stat(folder)).mode & 0o777).toBe(0o700);
    expect((await stat(one)).mode & 0o777).toBe(0o600);
  } finally {
    await media.cleanup();
  }
  await expect(stat(folder)).rejects.toMatchObject({code: 'ENOENT'});
});
