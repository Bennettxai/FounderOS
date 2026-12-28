import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { railNav } from '@/app/frame/rail';
import { LocalLook, prepareWallpaper, useWorkspaceLook } from '@/lib/workspace-look';
import { AppProvider } from '@/components/ui/app-provider';
import { WorkspaceAppearance } from '@/modules/settings/tabs/appearance';

const photo = { url: 'data:image/jpeg;base64,/9j/2Q==', tint: '#496694' };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('appearance on this device', () => {
  it('chooses a bundled wallpaper, remembers the selection locally and clears it', () => {
    function Panel() {
      const model = useWorkspaceLook('a', 'b');
      return <LocalLook.Provider value={model}><WorkspaceAppearance /></LocalLook.Provider>;
    }
    const mount = () => render(<AppProvider><Panel /></AppProvider>);
    const view = mount();
    const root = document.documentElement;
    expect(root.dataset.wallpaper).toBeUndefined();
    for (const name of ['Pandemonium', 'Roman Triumph']) {
      const choice = screen.getByRole('button', { name });
      fireEvent.click(choice);
      expect(choice.getAttribute('aria-pressed')).toBe('true');
      const src = choice.querySelector('img')!.getAttribute('src')!;
      expect(src).toMatch(/\.webp$/);
      expect(root.style.getPropertyValue('--workspace-image')).toContain(src);
    }
    expect(localStorage.getItem('fos-look:["a","b"]:photo')).toBe('"roman-triumph"');
    view.unmount();
    mount();
    expect(screen.getByRole('button', { name: 'Roman Triumph' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    expect(root.dataset.wallpaper).toBeUndefined();
    expect(localStorage.getItem('fos-look:["a","b"]:photo')).toBeNull();
  });

  it('never mirrors a wallpaper to the network, cookie or another user or workspace', () => {
    const network = vi.spyOn(globalThis, 'fetch');
    const first = { user: 'u1', workspace: 'w1' };
    const { result, rerender, unmount } = renderHook(({ user, workspace }) => useWorkspaceLook(user, workspace), { initialProps: first });
    act(() => result.current.change({ photo, show: 50, shade: 65, hidden: ['agents'] }));
    const root = document.documentElement;
    expect(root.dataset.wallpaper).toBe('on');
    expect(root.style.getPropertyValue('--workspace-image')).toContain(photo.url);
    expect(document.cookie).not.toContain('jpeg');
    expect(localStorage.getItem('fos-appearance')).toBeNull();
    expect(network).not.toHaveBeenCalled();
    const stale = result.current.change;
    rerender({ ...first, workspace: 'w2' });
    act(() => stale({ photo }));
    expect(result.current.look.photo).toBeNull();
    expect(result.current.look.hidden).toEqual([]);
    expect(root.style.getPropertyValue('--workspace-image')).toBe('');
    rerender({ ...first, user: 'u2' });
    expect(result.current.look.photo).toBeNull();
    rerender(first);
    expect(result.current.look).toMatchObject({
      photo,
      show: 50,
      shade: 65,
      hidden: ['agents'],
    });
    unmount();
    expect(root.dataset.wallpaper).toBeUndefined();
    expect(root.style.getPropertyValue('--workspace-tint')).toBe('');
  });

  it('keeps images out of slider writes, removes them, and ignores injected CSS and external URLs on read', () => {
    const mount = () => renderHook(() => useWorkspaceLook('a', 'b'));
    const hook = mount();
    act(() => hook.result.current.change({ photo }));
    const key = Object.keys(localStorage).find((k) => localStorage.getItem(k)?.includes(photo.url))!;
    const writes = vi.fn(localStorage.setItem.bind(localStorage));
    vi.stubGlobal('localStorage', { setItem: writes });
    act(() => hook.result.current.change({ shade: 70 }));
    expect(writes).toHaveBeenCalledOnce();
    expect(writes.mock.calls.every(([, v]) => !v.includes('jpeg'))).toBe(true);
    vi.unstubAllGlobals();
    act(() => hook.result.current.change({ photo: null }));
    expect(localStorage.getItem(key)).toBeNull();
    expect(document.documentElement.dataset.wallpaper).toBeUndefined();
    hook.unmount();
    for (const unsafe of [
      { url: 'https://example.invalid/photo', tint: photo.tint },
      { ...photo, tint: 'url(//example.invalid)' },
      { ...photo, url: photo.url + '") , url(//example.invalid)' },
    ]) {
      localStorage.setItem(key, JSON.stringify(unsafe));
      const next = mount();
      expect(next.result.current.look.photo).toBeNull();
      next.unmount();
    }
  });

  it('reports failed storage without replacing the last saved picture', () => {
    const { result } = renderHook(() => useWorkspaceLook('a', 'b'));
    act(() => result.current.change({ photo }));
    vi.stubGlobal('localStorage', {
      setItem() {
        throw new Error('quota');
      },
    });
    act(() => result.current.change({ photo: { ...photo, tint: '#110022' } }));
    expect(result.current.look.photo).toEqual(photo);
    expect(result.current.error).toMatch(/storage/i);
  });

  it('uses the shared ground and keeps full transparency and motion opt-in', () => {
    const css = readFileSync('src/styles/workspace.css', 'utf8');
    expect(readFileSync('src/main.tsx', 'utf8')).toContain('./styles/workspace.css');
    expect(css).toContain("[data-wallpaper='on'][data-transparency='full']");
    expect(css).toContain("[data-slot='ground']");
    expect(css).toContain('var(--workspace-image)');
    expect(css).toContain('[data-canvas-zoom-pill]');
    expect(css).toMatch(/data-motion='full'[^{}]+data-conductor-bar[^{}]+\{[^}]+animation:/);
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('prefers-reduced-transparency');
  });

  it('only accepts bounded raster photos and re-encodes them without their file metadata', async () => {
    const bitmap = { width: 4000, height: 2000, close: vi.fn() };
    const decode = vi.fn().mockResolvedValue(bitmap);
    vi.stubGlobal('createImageBitmap', decode);
    await expect(prepareWallpaper(new File(['<svg/>'], 'bad.svg', { type: 'image/svg+xml' }))).rejects.toThrow();
    expect(decode).not.toHaveBeenCalled();
    const ctx = {
      drawImage: vi.fn(),
      getImageData: () => ({ data: [73, 102, 148, 255] }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(photo.url);
    expect(await prepareWallpaper(new File(['metadata'], 'personal.png', { type: 'image/png' }))).toEqual(photo);
    expect(encode).toHaveBeenCalledWith('image/jpeg', expect.any(Number));
    expect(ctx.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 2048, 1024);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it('exposes a 50% limit, photo removal and sidebar controls, with Apps and Settings always reachable', () => {
    function Panel() {
      const model = useWorkspaceLook('a', 'b');
      return (
        <LocalLook.Provider value={model}>
          <button onClick={() => model.change({ photo })}>Simulate import</button>
          <WorkspaceAppearance />
        </LocalLook.Provider>
      );
    }
    render(
      <AppProvider>
        <Panel />
      </AppProvider>,
    );
    fireEvent.click(screen.getByText('Simulate import'));
    expect(screen.getByRole('slider', { name: 'Transparency' }).getAttribute('max')).toBe('50');
    expect(screen.getByRole('slider', { name: 'Light to dark' })).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Agents' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    expect(document.documentElement.dataset.wallpaper).toBeUndefined();
    const rail = railNav({ brain: false }, { pins: [] }, ['terminals', 'agents', 'settings', 'apps']);
    expect(rail.keys.map((i) => i.id)).toEqual(['work', 'apps', 'settings']);
    expect(rail.nav[0].items.map((i) => i.id)).toEqual(['work', 'apps']);
    expect(rail.footer[0].id).toBe('settings');
  });
});
