import { wallpapers } from '../../../../web/wallpapers';

export type ThemePhoto = { src: string; color: string };
export const photoTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
const encodedLimit = 1_600_000;

export function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
}

function isPhotoSource(value: unknown): value is string {
  return typeof value === 'string' && value.length <= encodedLimit &&
    /^data:image\/jpeg;base64,\/9j\/[a-z0-9+/]+={0,2}$/i.test(value);
}

export function readPhoto(value: string | null): ThemePhoto | undefined {
  if (!value || value.length > encodedLimit + 100) return;
  try {
    const saved = JSON.parse(value);
    const preset = wallpapers.find(item => item.id === saved);
    if (preset) return preset;
    const { src, color } = saved;
    if (isPhotoSource(src) && isColor(color)) return { src, color };
  } catch { /* Ignore interrupted or invalid preferences. */ }
}

// Group the thumbnail's colors before averaging, so a blue sky and an orange
// sunset yield one recognizable accent rather than a muddy gray.
function photoColor(data: Uint8ClampedArray) {
  const groups = new Map<number, number[]>();
  let best: number[] | undefined;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!, alpha = data[i + 3]!;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (alpha < 128 || chroma < 18) continue;
    const key = (r >> 6) * 16 + (g >> 6) * 4 + (b >> 6);
    const group = groups.get(key) ?? [0, 0, 0, 0];
    group[0]! += chroma;
    group[1]! += r * chroma;
    group[2]! += g * chroma;
    group[3]! += b * chroma;
    groups.set(key, group);
    if (!best || group[0]! > best[0]!) best = group;
  }
  if (!best) return '#a2a6ae';
  return '#' + best.slice(1).map(c => Math.round(c / best[0]!).toString(16).padStart(2, '0')).join('');
}

export async function prepareThemePhoto(file: File): Promise<ThemePhoto> {
  if (!photoTypes.includes(file.type) || !file.size || file.size > 25 * 1024 ** 2) {
    throw new Error('Choose a JPG, PNG, WebP or AVIF photo up to 25 MB.');
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('Could not read this photo. Try a different file.');
  });
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 64_000_000) {
      throw new Error('Choose a smaller photo, up to 64 megapixels.');
    }
    // Save only the downsampled pixels. Neither a path nor the original file
    // (including EXIF and location metadata) goes into preferences.
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not prepare this photo. Try reopening FounderOS.');
    function draw(longEdge: number) {
      const scale = Math.min(1, longEdge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    }
    draw(2560);
    let src = canvas.toDataURL('image/jpeg', .83);
    if (src.length > encodedLimit) {
      draw(1536);
      src = canvas.toDataURL('image/jpeg', .65);
    }
    if (!isPhotoSource(src)) throw new Error('This photo is too detailed to save. Try a smaller copy.');
    canvas.width = canvas.height = 32;
    ctx.drawImage(bitmap, 0, 0, 32, 32);
    return { src, color: photoColor(ctx.getImageData(0, 0, 32, 32).data) };
  } finally {
    bitmap.close();
  }
}
