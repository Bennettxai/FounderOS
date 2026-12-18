import { describe, expect, test } from 'vitest';
import type { ActionResult } from '../src/shared/workspace-data';
import {
  canOpenInParadev,
  copyWorkspacePath,
  createNoticeStore,
  NOTICE_MS,
  openWorkspaceInParadev,
  revealWorkspace,
} from '../src/renderer/terminal/workspace-actions';
import type { Workspace } from '../src/renderer/terminal/workspaces';

const listed: Workspace = {
  id: 'ws-1',
  name: 'feature',
  projectId: 'p1',
  projectName: 'Alpha',
  cwd: { root: '/work/alpha/feature' },
  path: '/work/alpha/feature',
  type: 'worktree',
  exists: true,
  listedBy: 'paradev',
};
const home: Workspace = { id: 'home', name: 'Home', projectName: 'This Mac', cwd: 'home', path: '/Users/b', type: 'builtin' };

/** The two calls of the preload API the actions use, recording what they were asked. */
function fakeApi(answer: ActionResult | Error = { ok: true }) {
  const asked: Array<[string, string]> = [];
  const reply = (what: string, arg: string): Promise<ActionResult> => {
    asked.push([what, arg]);
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  };
  return { asked, api: { reveal: (root: string) => reply('reveal', root), openInParadev: (id: string) => reply('open', id) } };
}

describe('revealWorkspace: Reveal in Finder', () => {
  test('asks main with the exact folder main handed out, and says nothing when it worked', async () => {
    const { api, asked } = fakeApi();
    expect(await revealWorkspace(api, listed)).toEqual({ ok: true, text: null });
    expect(asked).toEqual([['reveal', '/work/alpha/feature']]);
  });

  test("a refusal is said, with main's reason", async () => {
    const { api } = fakeApi({ ok: false, error: 'That workspace folder is not there any more.' });
    expect(await revealWorkspace(api, listed)).toEqual({
      ok: false,
      text: 'Could not reveal feature in Finder: That workspace folder is not there any more.',
    });
  });

  test('a call that throws is said too, never thrown on', async () => {
    const { api } = fakeApi(new Error('ipc gone'));
    expect(await revealWorkspace(api, listed)).toEqual({ ok: false, text: 'Could not reveal feature in Finder: ipc gone' });
  });
});

describe('openWorkspaceInParadev: Open in Paradev', () => {
  test('only a workspace Paradev listed, and still lists, can be opened there', () => {
    expect(canOpenInParadev(listed)).toBe(true);
    expect(canOpenInParadev(home)).toBe(false);
    expect(canOpenInParadev({ ...listed, listedBy: 'git-worktree' })).toBe(false);
    expect(canOpenInParadev({ ...listed, unlisted: true })).toBe(false);
  });

  test('asks main by the workspace id (main builds the link itself)', async () => {
    const { api, asked } = fakeApi();
    expect(await openWorkspaceInParadev(api, listed)).toEqual({ ok: true, text: null });
    expect(asked).toEqual([['open', 'ws-1']]);
  });

  test('main is not asked about a workspace that is not Paradev\'s', async () => {
    const { api, asked } = fakeApi();
    expect(await openWorkspaceInParadev(api, home)).toEqual({ ok: false, text: 'Home is not a Paradev workspace.' });
    expect(asked).toEqual([]);
  });

  test('a refusal or a thrown call is said', async () => {
    expect(await openWorkspaceInParadev(fakeApi({ ok: false, error: 'Nothing opens paradev:// links.' }).api, listed)).toEqual({
      ok: false,
      text: 'Could not open feature in Paradev: Nothing opens paradev:// links.',
    });
    expect(await openWorkspaceInParadev(fakeApi(new Error('ipc gone')).api, listed)).toEqual({
      ok: false,
      text: 'Could not open feature in Paradev: ipc gone',
    });
  });
});

describe('copyWorkspacePath: Copy path', () => {
  test('writes the folder to the clipboard and says so', async () => {
    const written: string[] = [];
    const clipboard = { writeText: async (text: string) => void written.push(text) };
    expect(await copyWorkspacePath(clipboard, listed)).toEqual({ ok: true, text: 'Path copied' });
    expect(written).toEqual(['/work/alpha/feature']);
  });

  test('a clipboard that refuses is said, with its reason', async () => {
    const clipboard = { writeText: () => Promise.reject(new Error('Document is not focused.')) };
    expect(await copyWorkspacePath(clipboard, listed)).toEqual({ ok: false, text: 'Could not copy the path: Document is not focused.' });
  });

  test('no clipboard at all is said as well', async () => {
    expect(await copyWorkspacePath(undefined, listed)).toEqual({ ok: false, text: 'Could not copy the path: this window has no clipboard.' });
  });
});

describe('createNoticeStore: brief notices, so a failure is seen and then gets out of the way', () => {
  /** Timers the test fires by hand. */
  function fakeTimers() {
    const pending = new Map<number, { run(): void; ms: number }>();
    let next = 1;
    return {
      schedule: (run: () => void, ms: number) => {
        const id = next++;
        pending.set(id, { run, ms });
        return () => void pending.delete(id);
      },
      pending,
      fire: () => {
        for (const [id, timer] of [...pending]) {
          pending.delete(id);
          timer.run();
        }
      },
    };
  }

  test('a shown notice is listed, newest last, and listeners hear of it', () => {
    const timers = fakeTimers();
    const store = createNoticeStore({ schedule: timers.schedule });
    let heard = 0;
    store.subscribe(() => (heard += 1));
    store.show({ ok: false, text: 'first' });
    store.show({ ok: true, text: 'second' });
    expect(store.get().map((n) => [n.tone, n.text])).toEqual([
      ['error', 'first'],
      ['info', 'second'],
    ]);
    expect(heard).toBe(2);
    expect(new Set(store.get().map((n) => n.id)).size).toBe(2);
  });

  test('an outcome with nothing to say shows nothing', () => {
    const store = createNoticeStore({ schedule: fakeTimers().schedule });
    store.show({ ok: true, text: null });
    expect(store.get()).toEqual([]);
  });

  test('a notice goes away on its own after a few seconds', () => {
    const timers = fakeTimers();
    const store = createNoticeStore({ schedule: timers.schedule });
    store.show({ ok: false, text: 'gone soon' });
    expect([...timers.pending.values()].map((t) => t.ms)).toEqual([NOTICE_MS]);
    timers.fire();
    expect(store.get()).toEqual([]);
  });

  test('or when it is dismissed, which also drops its timer', () => {
    const timers = fakeTimers();
    const store = createNoticeStore({ schedule: timers.schedule });
    store.show({ ok: false, text: 'one' });
    store.show({ ok: false, text: 'two' });
    store.dismiss(store.get()[0]!.id);
    expect(store.get().map((n) => n.text)).toEqual(['two']);
    expect(timers.pending.size).toBe(1);
  });

  test('only the newest few are kept', () => {
    const store = createNoticeStore({ schedule: fakeTimers().schedule });
    for (const text of ['a', 'b', 'c', 'd', 'e']) store.show({ ok: false, text });
    expect(store.get().map((n) => n.text)).toEqual(['c', 'd', 'e']);
  });

  test('the list is the same array until it changes', () => {
    const store = createNoticeStore({ schedule: fakeTimers().schedule });
    const empty = store.get();
    expect(store.get()).toBe(empty);
    store.dismiss(99);
    expect(store.get()).toBe(empty);
  });
});
