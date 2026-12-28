import { createContext, useLayoutEffect, useMemo, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { wallpapers } from '../../wallpapers';

// Deliberately separate from the account appearance cookie and sync API.
const photoSchema = z.object({
  url: z
    .string()
    .max(1_500_000)
    .regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]*={0,2}$/),
  tint: z.string().regex(/^#[0-9a-f]{6}$/i),
});
const options = z.object({
  show: z.number().int().min(0).max(50).default(40),
  shade: z.number().int().min(0).max(100).default(50),
  hidden: z.array(z.enum(['terminals', 'brain', 'agents'])).default([]),
});

type Photo = z.infer<typeof photoSchema>;
type Look = z.infer<typeof options> & { photo: Photo | null };
export const LocalLook = createContext<ReturnType<typeof useWorkspaceLook> | null>(null);

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

function lookStore(key: string | null) {
  const photoKey = key + ':photo';
  const settings = key && options.safeParse(read(key)).data;
  const saved = key ? read(photoKey) : null;
  const preset = wallpapers.find((item) => item.id === saved);
  const photo = preset ? { url: preset.src, tint: preset.color } : photoSchema.safeParse(saved).data;
  let state = {
    look: { ...(settings || options.parse({})), photo: photo ?? null } as Look,
    error: '',
  };
  const listeners = new Set<() => void>();
  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    snapshot: () => state,
    change(patch: Partial<Look>) {
      if (!key) return;
      try {
        const next = { ...state.look, ...patch };
        if ('photo' in patch) {
          if (next.photo) {
            const preset = wallpapers.find((item) => item.src === next.photo?.url);
            localStorage.setItem(photoKey, JSON.stringify(preset?.id ?? photoSchema.parse(next.photo)));
          } else localStorage.removeItem(photoKey);
        }
        // Never serialize the image during a slider drag.
        if (Object.keys(patch).some((k) => k !== 'photo')) localStorage.setItem(key, JSON.stringify(options.parse(next)));
        state = { look: next, error: '' };
      } catch {
        state = {
          ...state,
          error: 'Could not save to device storage. Free some space or try a smaller photo.',
        };
      }
      listeners.forEach((notify) => notify());
    },
  };
}

export function useWorkspaceLook(userId: string, workspaceId?: string) {
  const store = useMemo(() => lookStore(workspaceId && userId ? 'fos-look:' + JSON.stringify([userId, workspaceId]) : null), [userId, workspaceId]);
  const { look, error } = useSyncExternalStore(store.subscribe, store.snapshot);
  const { photo, show, shade } = look;
  useLayoutEffect(() => {
    if (!photo) return;
    const root = document.documentElement;
    root.style.setProperty('--workspace-image', 'url("' + photo.url + '")');
    root.style.setProperty('--workspace-tint', photo.tint);
    root.dataset.wallpaper = 'on';
    return () => {
      delete root.dataset.wallpaper;
      root.style.removeProperty('--workspace-image');
      root.style.removeProperty('--workspace-tint');
    };
  }, [photo]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--workspace-show', show + '%');
    root.style.setProperty('--workspace-light', String(1.5 - shade / 100));
    return () => {
      root.style.removeProperty('--workspace-show');
      root.style.removeProperty('--workspace-light');
    };
  }, [show, shade]);
  return { look, error, change: store.change };
}

/** Keep only a scaled raster, without the source filename, GPS or EXIF. */
export async function prepareWallpaper(file: File): Promise<Photo> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 16 * 1024 * 1024) {
    throw new Error('Choose a JPEG, PNG or WebP up to 16 MB.');
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This device could not prepare the photo.');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let url = canvas.toDataURL('image/jpeg', 0.84);
    if (url.length > 1_500_000) url = canvas.toDataURL('image/jpeg', 0.62);
    canvas.width = canvas.height = 1;
    ctx.drawImage(bitmap, 0, 0, 1, 1);
    const tint = '#' + Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), (v) => v.toString(16).padStart(2, '0')).join('');
    const photo = photoSchema.safeParse({ url, tint });
    if (!photo.success) throw new Error('Choose a smaller photo.');
    return photo.data;
  } finally {
    bitmap.close();
  }
}
